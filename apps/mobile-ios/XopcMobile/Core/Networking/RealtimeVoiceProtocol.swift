import Foundation

enum RealtimeVoiceProtocolError: Error, Equatable, Sendable {
    case invalidFrame
    case invalidEvent
}

struct RealtimeVoiceV4Frame: Equatable, Sendable {
    let kind: RealtimeVoiceProtocol.FrameKind
    let codec: RealtimeVoiceProtocol.FrameCodec
    let flags: RealtimeVoiceProtocol.FrameFlags
    let connectionEpoch: UInt16
    let durationMs: UInt16
    let streamId: UInt32
    let sequence: UInt32
    let timestampMs: UInt32
    let payload: Data

    init(
        kind: RealtimeVoiceProtocol.FrameKind,
        codec: RealtimeVoiceProtocol.FrameCodec,
        flags: RealtimeVoiceProtocol.FrameFlags = [],
        connectionEpoch: UInt16,
        durationMs: UInt16 = 20,
        streamId: UInt32,
        sequence: UInt32,
        timestampMs: UInt32 = 0,
        payload: Data
    ) {
        self.kind = kind
        self.codec = codec
        self.flags = flags
        self.connectionEpoch = connectionEpoch
        self.durationMs = durationMs
        self.streamId = streamId
        self.sequence = sequence
        self.timestampMs = timestampMs
        self.payload = payload
    }
}

struct RealtimeVoiceDownlinkFrame: Equatable, Sendable {
    let connectionEpoch: UInt16
    let responseID: String
    let streamId: UInt32
    let codec: RealtimeVoiceProtocol.FrameCodec
    let sequence: UInt32
    let mediaTimestampMs: Double
    let audio: Data
}

enum RealtimeVoiceProtocol {
    static let version = 4
    static let webSocketPath = "/api/voice/realtime/v4/ws"
    static let proxyTransportQuery = "transport=voice-v4"
    static let maxFrameBytes = 64 * 1024
    static let maxDatagramBytes = 1200
    static let maxEventBytes = 64 * 1024
    static let headerBytes = 24
    static let magic: UInt32 = 0x584F_5034 // "XOP4"

    enum FrameKind: UInt8, Equatable, Sendable {
        case uplink = 1
        case downlink = 2
        case uplinkProbe = 3
        case downlinkFeedback = 4
    }

    enum FrameCodec: UInt8, Equatable, Sendable {
        case pcmS16LE = 1
        case opus = 2
    }

    struct FrameFlags: OptionSet, Equatable, Sendable {
        let rawValue: UInt8

        static let start = FrameFlags(rawValue: 1 << 0)
        static let end = FrameFlags(rawValue: 1 << 1)
        static let dtx = FrameFlags(rawValue: 1 << 2)
        static let hasFec = FrameFlags(rawValue: 1 << 3)
        static let bargeInMarker = FrameFlags(rawValue: 1 << 4)
        static let validMask: UInt8 = 0x1F
    }

    /// Encodes a compact 24-byte big-endian `XOP4` frame matching `packages/realtime-protocol/src/voice-frame-v4.ts`.
    static func encodeFrame(_ frame: RealtimeVoiceV4Frame) throws -> Data {
        let isControlProbe = frame.kind == .uplinkProbe || frame.kind == .downlinkFeedback
        let isDtx = frame.flags.contains(.dtx)
        guard (frame.flags.rawValue & ~FrameFlags.validMask) == 0,
              frame.connectionEpoch >= 1,
              frame.durationMs == 20,
              frame.streamId >= 1,
              frame.sequence >= 1,
              headerBytes + frame.payload.count <= maxFrameBytes
        else {
            throw RealtimeVoiceProtocolError.invalidFrame
        }

        if !isControlProbe {
            switch frame.codec {
            case .pcmS16LE:
                guard !frame.payload.isEmpty, frame.payload.count.isMultiple(of: 2) else {
                    throw RealtimeVoiceProtocolError.invalidFrame
                }
            case .opus:
                guard isDtx || !frame.payload.isEmpty else {
                    throw RealtimeVoiceProtocolError.invalidFrame
                }
            }
        }

        var out = Data(capacity: headerBytes + frame.payload.count)
        out.appendBigEndian(magic)
        out.append(contentsOf: [
            UInt8(version),
            frame.kind.rawValue,
            frame.codec.rawValue,
            frame.flags.rawValue
        ])
        out.appendBigEndian(frame.connectionEpoch)
        out.appendBigEndian(frame.durationMs)
        out.appendBigEndian(frame.streamId)
        out.appendBigEndian(frame.sequence)
        out.appendBigEndian(frame.timestampMs)
        out.append(frame.payload)
        return out
    }

    static func decodeFrame(_ data: Data, expectedKind: FrameKind? = nil) throws -> RealtimeVoiceV4Frame {
        let bytes = [UInt8](data)
        guard bytes.count >= headerBytes,
              bytes.count <= maxFrameBytes,
              bigEndian(bytes, at: 0, as: UInt32.self) == magic,
              bytes[4] == UInt8(version),
              let kind = FrameKind(rawValue: bytes[5]),
              expectedKind == nil || expectedKind == kind,
              let codec = FrameCodec(rawValue: bytes[6]),
              (bytes[7] & ~FrameFlags.validMask) == 0,
              let connectionEpoch = bigEndian(bytes, at: 8, as: UInt16.self), connectionEpoch >= 1,
              let durationMs = bigEndian(bytes, at: 10, as: UInt16.self), durationMs == 20,
              let streamId = bigEndian(bytes, at: 12, as: UInt32.self), streamId >= 1,
              let sequence = bigEndian(bytes, at: 16, as: UInt32.self), sequence >= 1,
              let timestampMs = bigEndian(bytes, at: 20, as: UInt32.self)
        else {
            throw RealtimeVoiceProtocolError.invalidFrame
        }

        let flags = FrameFlags(rawValue: bytes[7])
        let payload = Data(bytes[headerBytes...])
        let isControlProbe = kind == .uplinkProbe || kind == .downlinkFeedback
        let isDtx = flags.contains(.dtx)
        if !isControlProbe {
            switch codec {
            case .pcmS16LE:
                guard !payload.isEmpty, payload.count.isMultiple(of: 2) else {
                    throw RealtimeVoiceProtocolError.invalidFrame
                }
            case .opus:
                guard isDtx || !payload.isEmpty else {
                    throw RealtimeVoiceProtocolError.invalidFrame
                }
            }
        }

        return RealtimeVoiceV4Frame(
            kind: kind,
            codec: codec,
            flags: flags,
            connectionEpoch: connectionEpoch,
            durationMs: durationMs,
            streamId: streamId,
            sequence: sequence,
            timestampMs: timestampMs,
            payload: payload
        )
    }

    static func encodeUplink(
        connectionEpoch: UInt16,
        streamId: UInt32,
        sequence: UInt32,
        timestampMs: UInt32 = 0,
        codec: FrameCodec = .pcmS16LE,
        start: Bool = false,
        end: Bool = false,
        flags extraFlags: FrameFlags = [],
        audio: Data
    ) throws -> Data {
        var flags = extraFlags
        if start {
            flags.insert(.start)
        }
        if end {
            flags.insert(.end)
        }
        return try encodeFrame(RealtimeVoiceV4Frame(
            kind: .uplink,
            codec: codec,
            flags: flags,
            connectionEpoch: connectionEpoch,
            durationMs: 20,
            streamId: streamId,
            sequence: sequence,
            timestampMs: timestampMs,
            payload: audio
        ))
    }

    static func decodeDownlink(_ data: Data) throws -> RealtimeVoiceV4Frame {
        try decodeFrame(data, expectedKind: .downlink)
    }

    static func isV4Frame(_ data: Data) -> Bool {
        guard data.count >= 5 else { return false }
        let bytes = [UInt8](data.prefix(5))
        return bigEndian(bytes, at: 0, as: UInt32.self) == magic && bytes[4] == UInt8(version)
    }

    static func decodeEvent(_ data: Data) throws -> RealtimeVoiceEvent {
        guard data.count <= maxEventBytes,
              let event = try? JSONDecoder().decode(RealtimeVoiceEvent.self, from: data),
              event.protocolVersion == version,
              !event.eventId.isEmpty,
              !event.sessionId.isEmpty,
              !event.type.isEmpty,
              event.seq > 0
        else {
            throw RealtimeVoiceProtocolError.invalidEvent
        }
        return event
    }

    private static func bigEndian<T: FixedWidthInteger>(_ bytes: [UInt8], at offset: Int, as _: T.Type) -> T? {
        guard offset + MemoryLayout<T>.size <= bytes.count else { return nil }
        return bytes[offset ..< offset + MemoryLayout<T>.size].reduce(T.zero) { ($0 << 8) | T($1) }
    }
}

private extension Data {
    mutating func appendBigEndian<T: FixedWidthInteger>(_ value: T) {
        for shift in stride(from: (MemoryLayout<T>.size - 1) * 8, through: 0, by: -8) {
            append(UInt8(truncatingIfNeeded: value >> shift))
        }
    }
}
