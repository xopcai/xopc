import CoreGraphics
import Foundation

enum BrowserViewportPreset: String, Codable, Equatable, Sendable {
    case mobile
    case desktop

    var toggled: Self {
        self == .mobile ? .desktop : .mobile
    }
}

struct BrowserViewportInfo: Codable, Equatable, Sendable {
    let width: Int
    let height: Int
    let dpr: Double?
    let preset: BrowserViewportPreset?
    let isMobile: Bool?
    let hasTouch: Bool?

    init(
        width: Int,
        height: Int,
        dpr: Double? = nil,
        preset: BrowserViewportPreset? = nil,
        isMobile: Bool? = nil,
        hasTouch: Bool? = nil
    ) {
        self.width = width
        self.height = height
        self.dpr = dpr
        self.preset = preset
        self.isMobile = isMobile
        self.hasTouch = hasTouch
    }

    var resolvedPreset: BrowserViewportPreset {
        if let preset {
            return preset
        }
        if isMobile == true {
            return .mobile
        }
        if height > width, width > 0 {
            return .mobile
        }
        return .desktop
    }

    var size: CGSize {
        if width > 0, height > 0 {
            return CGSize(width: width, height: height)
        }
        return resolvedPreset == .mobile
            ? CGSize(width: 390, height: 844)
            : CGSize(width: 1280, height: 720)
    }

    var aspectRatio: CGFloat {
        let resolved = size
        guard resolved.height > 0 else { return 16.0 / 9.0 }
        return resolved.width / resolved.height
    }
}

struct RemoteFocusRect: Codable, Equatable, Sendable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct RemoteFocusInfo: Codable, Equatable, Sendable {
    let editable: Bool
    let inputType: String?
    let autocomplete: String?
    let rect: RemoteFocusRect?

    init(
        editable: Bool,
        inputType: String? = nil,
        autocomplete: String? = nil,
        rect: RemoteFocusRect? = nil
    ) {
        self.editable = editable
        self.inputType = inputType
        self.autocomplete = autocomplete
        self.rect = rect
    }

    var isPasswordField: Bool {
        inputType == "password" || autocomplete == "current-password" || autocomplete == "new-password"
    }
}

enum BrowserLiveMode: String, Codable, Equatable, Sendable {
    case managed
    case `extension`
}

enum BrowserLiveRunStatus: String, Codable, Equatable, Sendable {
    case running
    case needsUser = "needs_user"
    case human
    case ended
}

struct BrowserPreviewStatus: Codable, Equatable, Sendable {
    let available: Bool
    let mode: BrowserLiveMode?
    let interactive: Bool?
    let webrtcAvailable: Bool?
    let status: BrowserLiveRunStatus?
    let conversationId: String?
    let browserSessionId: String?
    let assistanceId: String?
    let reason: String?
    let url: String?
    let title: String?
    let viewport: BrowserViewportInfo?
    let ownControl: Bool?
    let controlOwner: String?
    let controlEpoch: Int?
    let privacyPaused: Bool?
    let focus: RemoteFocusInfo?

    init(
        available: Bool,
        mode: BrowserLiveMode? = nil,
        interactive: Bool? = nil,
        webrtcAvailable: Bool? = nil,
        status: BrowserLiveRunStatus? = nil,
        conversationId: String? = nil,
        browserSessionId: String? = nil,
        assistanceId: String? = nil,
        reason: String? = nil,
        url: String? = nil,
        title: String? = nil,
        viewport: BrowserViewportInfo? = nil,
        ownControl: Bool? = nil,
        controlOwner: String? = nil,
        controlEpoch: Int? = nil,
        privacyPaused: Bool? = nil,
        focus: RemoteFocusInfo? = nil
    ) {
        self.available = available
        self.mode = mode
        self.interactive = interactive
        self.webrtcAvailable = webrtcAvailable
        self.status = status
        self.conversationId = conversationId
        self.browserSessionId = browserSessionId
        self.assistanceId = assistanceId
        self.reason = reason
        self.url = url
        self.title = title
        self.viewport = viewport
        self.ownControl = ownControl
        self.controlOwner = controlOwner
        self.controlEpoch = controlEpoch
        self.privacyPaused = privacyPaused
        self.focus = focus
    }

    var isManaged: Bool {
        mode == .managed
    }

    var isInteractive: Bool {
        interactive == true && isManaged
    }

    var isWebRtcAvailable: Bool {
        if let webrtcAvailable {
            return webrtcAvailable
        }
        return available
    }

    var resolvedStatus: BrowserLiveRunStatus {
        status ?? (available ? .running : .ended)
    }

    var isOwnControl: Bool {
        ownControl == true
    }

    var isPrivacyPaused: Bool {
        privacyPaused == true
    }

    var resolvedPreset: BrowserViewportPreset {
        viewport?.resolvedPreset ?? .desktop
    }

    var isHTTPS: Bool {
        guard let url, let parsed = URL(string: url) else { return false }
        return parsed.scheme?.lowercased() == "https"
    }

    var displayDomain: String {
        if let url, let parsed = URL(string: url), let host = parsed.host, !host.isEmpty {
            return host
        }
        if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
            return title
        }
        return url ?? ""
    }

    func updatingOwnControl(
        ownControl: Bool,
        privacyPaused: Bool,
        focus: RemoteFocusInfo?
    ) -> BrowserPreviewStatus {
        BrowserPreviewStatus(
            available: available,
            mode: mode,
            interactive: interactive,
            webrtcAvailable: webrtcAvailable,
            status: status,
            conversationId: conversationId,
            browserSessionId: browserSessionId,
            assistanceId: assistanceId,
            reason: reason,
            url: url,
            title: title,
            viewport: viewport,
            ownControl: ownControl,
            controlOwner: controlOwner,
            controlEpoch: controlEpoch,
            privacyPaused: privacyPaused,
            focus: focus
        )
    }
}

struct BrowserLiveUpdatedEvent: Equatable, Sendable {
    let conversationId: String
    let status: BrowserPreviewStatus

    static func decode(fromFrameData data: Data) -> BrowserLiveUpdatedEvent? {
        struct Frame: Decodable {
            let kind: String?
            let payload: Payload?

            struct Payload: Decodable {
                let event: String?
                let data: BrowserPreviewStatus?
            }
        }

        guard let frame = try? JSONDecoder().decode(Frame.self, from: data),
              frame.kind == "realtime.event",
              frame.payload?.event == "browser.live.updated",
              let status = frame.payload?.data,
              let conversationId = status.conversationId,
              !conversationId.isEmpty
        else {
            return nil
        }
        return BrowserLiveUpdatedEvent(conversationId: conversationId, status: status)
    }
}

struct BrowserPreviewFrameMessage: Equatable, Sendable {
    let type: String
    let requestId: String?
    let quality: String?
    let snapshotToken: String?
    let reason: String?
    let origin: String?
    let mode: String?
    let dataChannel: Bool?
    let rawPayloadJSON: String

    static func decode(fromFrameData data: Data) -> BrowserPreviewFrameMessage? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              root["kind"] as? String == "browser.preview",
              let payload = root["payload"] as? [String: Any],
              let type = payload["type"] as? String,
              let payloadData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let rawJSON = String(data: payloadData, encoding: .utf8)
        else {
            return nil
        }
        return BrowserPreviewFrameMessage(
            type: type,
            requestId: payload["requestId"] as? String,
            quality: payload["quality"] as? String,
            snapshotToken: payload["snapshotToken"] as? String,
            reason: payload["reason"] as? String,
            origin: payload["origin"] as? String,
            mode: payload["mode"] as? String,
            dataChannel: payload["dataChannel"] as? Bool,
            rawPayloadJSON: rawJSON
        )
    }
}

enum BrowserInteractiveEvent: Encodable, Equatable, Sendable {
    enum PointerPhase: String, Encodable, Equatable, Sendable {
        case down
        case move
        case up
        case cancel
        case click
    }

    enum PointerButton: String, Encodable, Equatable, Sendable {
        case left
        case right
        case middle
    }

    enum PointerInputMode: String, Encodable, Equatable, Sendable {
        case touch
        case mouse
    }

    enum NavigateAction: String, Encodable, Equatable, Sendable {
        case back
        case forward
        case reload
    }

    case pointer(
        phase: PointerPhase,
        x: Double,
        y: Double,
        button: PointerButton? = nil,
        inputMode: PointerInputMode? = nil
    )
    case wheel(x: Double, y: Double, deltaX: Double, deltaY: Double)
    case text(String)
    case key(String)
    case navigate(NavigateAction)

    private enum CodingKeys: String, CodingKey {
        case kind, phase, x, y, button, inputMode, deltaX, deltaY, text, key, action
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .pointer(phase, x, y, button, inputMode):
            try container.encode("pointer", forKey: .kind)
            try container.encode(phase, forKey: .phase)
            try container.encode(min(1, max(0, x)), forKey: .x)
            try container.encode(min(1, max(0, y)), forKey: .y)
            if let button {
                try container.encode(button, forKey: .button)
            }
            if let inputMode {
                try container.encode(inputMode, forKey: .inputMode)
            }
        case let .wheel(x, y, deltaX, deltaY):
            try container.encode("wheel", forKey: .kind)
            try container.encode(min(1, max(0, x)), forKey: .x)
            try container.encode(min(1, max(0, y)), forKey: .y)
            try container.encode(min(2000, max(-2000, deltaX)), forKey: .deltaX)
            try container.encode(min(2000, max(-2000, deltaY)), forKey: .deltaY)
        case let .text(text):
            try container.encode("text", forKey: .kind)
            try container.encode(String(text.prefix(1024)), forKey: .text)
        case let .key(key):
            try container.encode("key", forKey: .kind)
            try container.encode(key, forKey: .key)
        case let .navigate(action):
            try container.encode("navigate", forKey: .kind)
            try container.encode(action, forKey: .action)
        }
    }
}

enum BrowserManagedFrameResponse: Equatable, Sendable {
    case frame(data: Data, seq: Int, width: Int?, height: Int?)
    case empty
    case privacyPaused
    case unavailable
}

// MARK: - REST Request / Response Bodies

private struct ManagedTakeoverBody: Encodable {
    let clientId: String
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
        clientID: String
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedTakeoverBody(clientId: clientID))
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
        epoch: Int?
    ) async throws -> BrowserPreviewStatus {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedOptionalEpochBody(clientId: clientID, epoch: epoch))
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
        clientID: String
    ) async throws {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(ManagedTakeoverBody(clientId: clientID))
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
        clientID: String
    ) async throws -> BrowserManagedFrameResponse {
        let segment = try pathSegment(conversationID)
        let url = try makeURL(
            path: "/api/browser/managed/\(segment)/frame",
            queryItems: [
                URLQueryItem(name: "after", value: String(max(0, after))),
                URLQueryItem(name: "clientId", value: clientID)
            ]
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
