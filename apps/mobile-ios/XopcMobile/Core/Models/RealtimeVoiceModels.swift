import Foundation

struct VoicePayload<Value: Decodable & Sendable>: Decodable, Sendable {
    let payload: Value
}

enum RealtimeVoiceMode: String, CaseIterable, Sendable {
    case automatic

    var title: LocalizedStringResource {
        switch self {
        case .automatic: "语音通话"
        }
    }
}

struct RealtimeVoiceClientCapabilities: Encodable, Equatable, Sendable {
    let hardwareAec: Bool
    var localBargeInFade: Bool = true
    var richCards: Bool = true
    var multimodalInput: String = "snapshot"
    var platform: String = "ios"
}

struct RealtimeVoiceSessionRequest: Encodable, Sendable {
    let purpose: String
    let conversationId: String?
    var language: String?
    let supportedProtocolVersions: [Int]
    let mediaPreferences: [String]
    let clientCapabilities: RealtimeVoiceClientCapabilities

    init(
        purpose: String = "conversation",
        conversationId: String?,
        language: String? = nil,
        hardwareAec: Bool = true,
        preferQuicOpus: Bool = true
    ) {
        self.purpose = purpose
        self.conversationId = conversationId
        self.language = language
        supportedProtocolVersions = [RealtimeVoiceProtocol.version]
        if purpose == "dictation" {
            mediaPreferences = ["websocket-pcm"]
        } else {
            mediaPreferences = preferQuicOpus ? ["quic-opus", "websocket-pcm"] : ["websocket-pcm"]
        }
        clientCapabilities = RealtimeVoiceClientCapabilities(hardwareAec: hardwareAec)
    }

    static func v4(
        conversationId: String,
        language: String? = nil,
        hardwareAec: Bool = true,
        preferQuicOpus: Bool = true
    ) -> RealtimeVoiceSessionRequest {
        RealtimeVoiceSessionRequest(
            purpose: "conversation",
            conversationId: conversationId,
            language: language,
            hardwareAec: hardwareAec,
            preferQuicOpus: preferQuicOpus
        )
    }
}

struct RealtimeVoiceSession: Decodable, Sendable {
    var timingMetrics: [String]?

    let sessionId: String
    let ticket: String
    var ticketExpiresAt: String?
    let resumeToken: String
    let resumeGraceMs: Int
    let websocketPath: String
    let protocolVersion: Int
    let connectionEpoch: UInt16
    var purpose: String?
    var inputMode: String?
    let bargeIn: BargeInConfig
    let inputFormat: AudioFormat
    let media: MediaFormat
    let limits: Limits
    let route: Route

    struct BargeInConfig: Decodable, Equatable, Sendable {
        let enabled: Bool
        let mode: String
        let localFadeMs: Int
    }

    struct AudioFormat: Decodable, Equatable, Sendable {
        let encoding: String
        let sampleRate: Int
        let channels: Int
    }

    struct QuicMediaContract: Decodable, Equatable, Sendable {
        let alpn: String
        let mediaToken: String
        let maxDatagramBytes: Int
    }

    struct MediaFormat: Decodable, Equatable, Sendable {
        let transport: String
        let codec: String
        let frameDurationMs: Int
        var opus: XopcVoiceOpusConfig?
        var quicMedia: QuicMediaContract?
    }

    struct Limits: Decodable, Equatable, Sendable {
        let maxBinaryFrameBytes: Int
        let maxSessionMs: Int
        let idleTimeoutMs: Int
    }

    struct Route: Decodable, Equatable, Sendable {
        let engine: String
    }

    private var isValidV4Base: Bool {
        protocolVersion == RealtimeVoiceProtocol.version
            && websocketPath == RealtimeVoiceProtocol.webSocketPath
            && connectionEpoch > 0
            && !resumeToken.isEmpty
            && resumeGraceMs >= 5_000
            && inputFormat.sampleRate == 16_000
            && inputFormat.channels == 1
            && inputFormat.encoding == "pcm_s16le"
            && media.frameDurationMs == 20
    }

    var supportsNativePCM: Bool {
        isValidV4Base
            && media.transport == "websocket-pcm"
            && media.codec == "pcm_s16le"
    }

    var supportsWebSocketOpus: Bool {
        isValidV4Base
            && media.transport == "websocket-opus"
            && media.codec == "opus"
            && media.opus != nil
    }

    var supportsQuicOpus: Bool {
        isValidV4Base
            && media.transport == "quic-opus"
            && media.codec == "opus"
            && media.quicMedia != nil
    }

    var supportsVoiceMedia: Bool {
        supportsNativePCM || supportsWebSocketOpus || supportsQuicOpus
    }
}

struct RealtimeVoiceApprovalRequest: Identifiable, Equatable, Sendable {
    enum RiskLevel: String, Codable, Equatable, Sendable {
        case low
        case medium
        case high
    }

    let requestId: String
    let taskId: String?
    let responseId: String?
    let kind: String
    let title: String
    let summary: String
    let operation: String
    let target: String?
    let impact: String?
    let riskLevel: RiskLevel
    let allowVoiceConfirm: Bool
    let choices: [ClarificationChoice]?
    let recommendedChoiceId: String?
    let argumentsPreview: [String: ClarificationJSON]?
    let version: Int
    let createdAt: Int?
    let expiresAt: Int?

    var id: String { requestId }

    /// High-risk operations or approvals disallowing voice confirmation always require explicit tap.
    var requiresExplicitButtonTap: Bool {
        riskLevel == .high || !allowVoiceConfirm
    }

    var formattedArgumentsPreview: [(key: String, value: String)] {
        guard let argumentsPreview, !argumentsPreview.isEmpty else { return [] }
        return argumentsPreview.keys.sorted().map { key in
            (key: key, value: Self.stringify(argumentsPreview[key] ?? .null))
        }
    }

    private static func stringify(_ value: ClarificationJSON) -> String {
        switch value {
        case let .string(text): return text
        case let .number(number): return number.truncatingRemainder(dividingBy: 1) == 0 ? "\(Int(number))" : "\(number)"
        case let .bool(flag): return flag ? "true" : "false"
        case .null: return "null"
        case .array, .object:
            return (try? JSONEncoder().encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        }
    }
}

struct RealtimeVoiceArtifact: Identifiable, Equatable, Sendable {
    enum Kind: String, Equatable, Sendable {
        case card
        case table
        case code
        case file
        case link
        case summary
        case unknown
    }

    let artifactId: String
    let taskId: String?
    let kind: Kind
    let rawKind: String
    let title: String
    let content: String
    let mimeType: String?
    let url: String?
    let receivedAt: Date

    var id: String { artifactId }
}

struct RealtimeVoiceMediaQuality: Equatable, Sendable {
    let rttMs: Double
    let jitterMs: Double
    let packetLossPct: Double
    let plcRatePct: Double
    let pathKind: String
    let level: String
}

struct RealtimeVoiceTranscriptItem: Identifiable, Equatable, Sendable {
    enum Role: String, Equatable, Sendable {
        case user
        case assistant
        case attachment
    }

    let id: String
    let role: Role
    var text: String
    let timestamp: Date
    var isFinal: Bool
}

struct RealtimeVoiceMetricSample: Encodable, Equatable, Sendable {
    let name: String
    var valueMs: Double?
    var count: Int?
    var responseId: String?
    var pathKind: String?
}

struct RealtimeVoiceEvent: Decodable, Sendable {
    let protocolVersion: Int
    let eventId: String
    let seq: Int
    let type: String
    let sessionId: String
    let payload: Payload

    struct Payload: Decodable, Sendable {
        let purpose: String?
        let connectionEpoch: UInt16?
        let resumeGraceMs: Int?
        let replayedEventCount: Int?
        let activeResponseId: String?
        let inputMode: String?
        let bargeIn: RealtimeVoiceSession.BargeInConfig?
        let inputFormat: RealtimeVoiceSession.AudioFormat?
        let media: RealtimeVoiceSession.MediaFormat?
        let heartbeatIntervalMs: Int?
        let route: RealtimeVoiceSession.Route?
        let responseId: String?
        let streamId: UInt32?
        let codec: String?
        let opus: XopcVoiceOpusConfig?
        let taskId: String?
        let toolCallId: String?
        let toolName: String?
        let status: String?
        let text: String?
        let utteranceId: String?
        let revision: Int?
        let delta: String?
        let audio: Bool?
        let finishReason: String?
        let reason: String?
        let code: String?
        let message: String?
        let recoverable: Bool?
        let requestId: String?
        let kind: String?
        let title: String?
        let summary: String?
        let operation: String?
        let target: String?
        let impact: String?
        let riskLevel: String?
        let allowVoiceConfirm: Bool?
        let choices: [ClarificationChoice]?
        let argumentsPreview: [String: ClarificationJSON]?
        let createdAt: Int?
        let expiresAt: Int?
        let question: String?
        let choiceDetails: [ClarificationChoice]?
        let interactionMode: String?
        let recommendedChoiceId: String?
        let approval: ClarificationApproval?
        let version: Int?
        let format: RealtimeVoiceSession.AudioFormat?
        let artifactId: String?
        let preview: String?
        let content: String?
        let mimeType: String?
        let openUri: String?
        let url: String?
        let rttMs: Double?
        let jitterMs: Double?
        let packetLossPct: Double?
        let plcRatePct: Double?
        let pathKind: String?
        let level: String?
        let turnId: String?
        let disposition: String?
        let confidence: Double?
        let source: String?
        let committed: Bool?
        let latencyMs: Double?
    }
}

struct RealtimeVoiceControlPayload: Encodable, Sendable {
    var sessionId: String?
    var ticket: String?
    var resumeToken: String?
    var lastServerSeq: Int?
    var activeResponseId: String?
    var muted: Bool?
    var responseId: String?
    var playedDurationMs: Int?
    var detectedAtMs: Int?
    var peakRms: Double?
    var taskId: String?
    var reason: String?
    var metric: String?
    var durationMs: Double?
    var samples: [RealtimeVoiceMetricSample]?
    var clientCapabilities: RealtimeVoiceClientCapabilities?
    var from: String?
    // swiftlint:disable:next identifier_name
    var to: String?
    var requestId: String?
    var decision: String?
    var source: String?
    var spokenUtteranceId: String?
    var attachmentId: String?
    var mimeType: String?
    var kind: String?
    var urlOrBase64Ref: String?
    var caption: String?
}

struct RealtimeVoiceControlMessage: Encodable, Sendable {
    let protocolVersion: Int
    let messageId = UUID().uuidString.lowercased()
    let type: String
    let sentAt = Int(Date().timeIntervalSince1970 * 1000)
    let payload: RealtimeVoiceControlPayload

    init(protocolVersion: Int = RealtimeVoiceProtocol.version, type: String, payload: RealtimeVoiceControlPayload) {
        self.protocolVersion = protocolVersion
        self.type = type
        self.payload = payload
    }
}

/// Monotonic reply timing. All mutations belong to the call's MainActor.
struct RealtimeVoiceFirstAudioTiming: Sendable {
    private struct Reply: Sendable {
        let stoppedAt: Double?
        var received = false
        var buffered = false
    }

    private var stoppedAt: Double?
    private var replies: [String: Reply] = [:]

    mutating func speechStarted() {
        stoppedAt = nil
    }

    mutating func speechStopped(_ now: Double) {
        stoppedAt = now
    }

    mutating func created(_ id: String) {
        guard !id.isEmpty, replies[id] == nil else { return }
        replies[id] = Reply(stoppedAt: stoppedAt)
        stoppedAt = nil
    }

    mutating func received(_ id: String, now: Double) -> Double? {
        guard var reply = replies[id], !reply.received else { return nil }
        reply.received = true
        replies[id] = reply
        return reply.stoppedAt.map { max(0, now - $0) }
    }

    mutating func buffered(_ id: String, now: Double) -> Double? {
        guard var reply = replies[id], reply.received, !reply.buffered else { return nil }
        reply.buffered = true
        replies[id] = reply
        return reply.stoppedAt.map { max(0, now - $0) }
    }

    mutating func finish(_ id: String) {
        replies.removeValue(forKey: id)
    }

    mutating func reset() {
        stoppedAt = nil; replies.removeAll()
    }
}

enum RealtimeVoiceReplyDisposition: Equatable, Sendable {
    case start
    case deferReply
    case reject

    static func resolve(
        activeID: String,
        activeDone: Bool,
        incomingID: String,
        pendingID: String = ""
    ) -> Self {
        if !pendingID.isEmpty, incomingID != pendingID {
            return .reject
        }
        if incomingID.isEmpty || activeID.isEmpty || incomingID == activeID {
            return .start
        }
        if activeDone {
            return .deferReply
        }
        return .reject
    }
}

/// Queues a single subsequent reply in wire order while the active response drains audio playback.
struct RealtimeVoiceDeferredReplies<Item: Sendable>: Sendable {
    static var maxItems: Int { 1024 }
    static var maxBytes: Int { 512 * 1024 }

    private(set) var responseID = ""
    private var entries: [Item] = []
    private var byteCount = 0

    var isEmpty: Bool { entries.isEmpty }
    mutating func begin(_ responseID: String) { self.responseID = responseID }

    @discardableResult
    mutating func append(_ item: Item, byteSize: Int) -> Bool {
        guard byteSize >= 0, entries.count < Self.maxItems, byteCount + byteSize <= Self.maxBytes else {
            return false
        }
        entries.append(item)
        byteCount += byteSize
        return true
    }

    mutating func takeAll() -> [Item] {
        let taken = entries
        reset()
        return taken
    }

    mutating func reset() {
        responseID = ""
        entries.removeAll()
        byteCount = 0
    }
}
