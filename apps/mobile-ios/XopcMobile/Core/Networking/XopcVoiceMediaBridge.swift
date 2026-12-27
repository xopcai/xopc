import Foundation
import os
#if canImport(XopcLinkFFI)
    import XopcLinkFFI
#endif

/// Opus codec configuration matching Rust `xopc_voice_media::OpusConfig` (camelCase JSON).
struct XopcVoiceOpusConfig: Codable, Equatable, Sendable {
    var sampleRate: UInt32
    var channels: UInt8
    var uplinkBitrateBps: UInt32
    var downlinkBitrateBps: UInt32
    var dtx: Bool
    var inbandFec: Bool

    init(
        sampleRate: UInt32 = 24_000,
        channels: UInt8 = 1,
        uplinkBitrateBps: UInt32 = 24_000,
        downlinkBitrateBps: UInt32 = 32_000,
        dtx: Bool = true,
        inbandFec: Bool = true
    ) {
        self.sampleRate = sampleRate
        self.channels = channels
        self.uplinkBitrateBps = uplinkBitrateBps
        self.downlinkBitrateBps = downlinkBitrateBps
        self.dtx = dtx
        self.inbandFec = inbandFec
    }
}

/// Configuration payload serialized to JSON for `xopc_voice_open`.
struct XopcVoiceMediaConfig: Encodable, Equatable, Sendable {
    let peerEndpointId: String
    var relayUrl: String?
    var directAddrs: [String]
    let sessionId: String
    let mediaToken: String
    var connectionEpoch: UInt16
    var sampleRateIn: UInt32
    var sampleRateOut: UInt32
    var codec: String
    var opus: XopcVoiceOpusConfig?

    init(
        peerEndpointId: String,
        relayUrl: String? = nil,
        directAddrs: [String] = [],
        sessionId: String,
        mediaToken: String,
        connectionEpoch: UInt16 = 1,
        sampleRateIn: UInt32 = 16_000,
        sampleRateOut: UInt32 = 24_000,
        codec: String = "opus",
        opus: XopcVoiceOpusConfig? = XopcVoiceOpusConfig()
    ) {
        self.peerEndpointId = peerEndpointId
        self.relayUrl = relayUrl
        self.directAddrs = directAddrs
        self.sessionId = sessionId
        self.mediaToken = mediaToken
        self.connectionEpoch = connectionEpoch
        self.sampleRateIn = sampleRateIn
        self.sampleRateOut = sampleRateOut
        self.codec = codec
        self.opus = opus
    }

    func encodeJSON() throws -> String {
        let data = try JSONEncoder().encode(self)
        guard let text = String(data: data, encoding: .utf8) else {
            throw XopcVoiceMediaBridgeError.invalidConfig("UTF-8 encoding failed")
        }
        return text
    }
}

struct XopcVoiceOpenResult: Decodable, Equatable, Sendable {
    let ok: Bool
    let datagram: Bool?
    let sessionTag: UInt32?
    let error: String?
}

enum XopcVoicePlaybackState: UInt8, Equatable, Sendable {
    case silence = 0
    case audio = 1
    case plcConcealed = 2
    case fadingOut = 3
}

struct XopcVoicePlaybackFrame: Equatable, Sendable {
    let samplesWritten: Int
    let streamId: UInt32
    let playedMs: UInt32
    let state: XopcVoicePlaybackState
}

enum XopcVoicePushResult: Equatable, Sendable {
    case sent
    case dtxSuppressed
    case failed(Int32)
}

/// Decoded snapshot returned by `xopc_voice_get_stats_json`.
struct XopcVoiceMediaStatsSnapshot: Decodable, Equatable, Sendable {
    struct Stats: Decodable, Equatable, Sendable {
        let rttMs: Double
        let jitterMs: Double
        let packetLossPct: Double
        let plcRatePct: Double
        let targetJitterMs: UInt32
        let queuedFrames: Int
        let underrunCount: UInt64
        let fecRecoveredCount: UInt64
        let plcFrames: UInt64
        let framesPlayed: UInt64
        let level: String
    }

    let ok: Bool
    let datagram: Bool?
    let pathKind: XopcLinkPathKind?
    let stats: Stats?
    let error: String?

    static func decodeStatsJSON(_ json: String) throws -> XopcVoiceMediaStatsSnapshot {
        try JSONDecoder().decode(XopcVoiceMediaStatsSnapshot.self, from: Data(json.utf8))
    }
}

enum XopcVoiceMediaBridgeError: LocalizedError, Equatable, Sendable {
    case ffiUnavailable
    case invalidConfig(String)
    case openFailed(String)
    case closed

    var errorDescription: String? {
        switch self {
        case .ffiUnavailable:
            "XopcLinkFFI voice media is unavailable in this build"
        case let .invalidConfig(message):
            "Invalid voice media configuration: \(message)"
        case let .openFailed(message):
            "Failed to open QUIC voice media session: \(message)"
        case .closed:
            "Voice media session is closed"
        }
    }
}

/// Abstract voice media session so `RealtimeVoiceAudio` and `RealtimeVoiceCall` can attach
/// either the live Rust QUIC-Opus FFI bridge or a test double without touching raw FFI pointers.
protocol XopcVoiceMediaSession: Sendable {
    var isDatagram: Bool { get }
    var sessionTag: UInt32 { get }

    func pushCapturePCM(
        streamId: UInt32,
        samples: UnsafeBufferPointer<Int16>,
        flags: UInt8,
        timestampMs: UInt32
    ) -> XopcVoicePushResult

    func pushCapturePCM(
        streamId: UInt32,
        pcmData: Data,
        flags: UInt8,
        timestampMs: UInt32
    ) -> XopcVoicePushResult

    func pollPlaybackPCM(into buffer: UnsafeMutableBufferPointer<Int16>) -> XopcVoicePlaybackFrame?
    func bargeInFade(streamId: UInt32, fadeMs: UInt16) -> UInt32
    func updateEpoch(_ newEpoch: UInt16) -> Bool
    func statsSnapshot() -> XopcVoiceMediaStatsSnapshot?
    func close()
}

/// Thread-safe Swift wrapper around the Rust `xopc_voice_*` C-ABI in `XopcLinkFFI`.
/// Owns an opaque `XopcVoiceHandle*` inside an `OSAllocatedUnfairLock` and guarantees
/// double-close safety plus automatic cleanup on `deinit`.
final class XopcVoiceMediaBridge: XopcVoiceMediaSession, @unchecked Sendable {
    static var isNativeAvailable: Bool {
        #if canImport(XopcLinkFFI)
            true
        #else
            false
        #endif
    }

    let isDatagram: Bool
    let sessionTag: UInt32
    private let lock = NSLock()
    private var voiceHandle: OpaquePointer?

    fileprivate init(voiceHandle: OpaquePointer, datagram: Bool, sessionTag: UInt32) {
        self.isDatagram = datagram
        self.sessionTag = sessionTag
        self.voiceHandle = voiceHandle
    }

    deinit {
        close()
    }

    #if canImport(XopcLinkFFI)
        /// Internal entry point invoked synchronously inside `XopcLinkTransport` while holding a valid
        /// `XopcLinkHandle*` so raw link pointers never cross concurrency boundaries.
        static func open(
            linkHandle: OpaquePointer,
            config: XopcVoiceMediaConfig
        ) throws -> XopcVoiceMediaBridge {
            let configJSON = try config.encodeJSON()
            var outResultPtr: UnsafeMutablePointer<CChar>?
            let rawVoiceHandle = configJSON.withCString { cConfig in
                xopc_voice_open(linkHandle, cConfig, &outResultPtr)
            }
            let responseText = consumeFFIString(outResultPtr)
            guard let rawVoiceHandle else {
                let decoded = try? JSONDecoder().decode(XopcVoiceOpenResult.self, from: Data(responseText.utf8))
                throw XopcVoiceMediaBridgeError.openFailed(decoded?.error ?? responseText)
            }
            guard let decoded = try? JSONDecoder().decode(XopcVoiceOpenResult.self, from: Data(responseText.utf8)),
                  decoded.ok
            else {
                xopc_voice_close(rawVoiceHandle)
                throw XopcVoiceMediaBridgeError.openFailed(responseText)
            }
            return XopcVoiceMediaBridge(
                voiceHandle: rawVoiceHandle,
                datagram: decoded.datagram ?? false,
                sessionTag: decoded.sessionTag ?? 0
            )
        }

        private static func consumeFFIString(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
            guard let ptr else { return "{}" }
            defer { xopc_link_string_free(ptr) }
            return String(cString: ptr)
        }
    #endif

    private func currentHandle() -> OpaquePointer? {
        lock.lock()
        defer { lock.unlock() }
        return voiceHandle
    }

    func pushCapturePCM(
        streamId: UInt32,
        samples: UnsafeBufferPointer<Int16>,
        flags: UInt8 = 0,
        timestampMs: UInt32
    ) -> XopcVoicePushResult {
        #if canImport(XopcLinkFFI)
            guard let handle = currentHandle(),
                  let baseAddress = samples.baseAddress,
                  !samples.isEmpty
            else { return .failed(-1) }
            let resultCode = xopc_voice_push_capture_pcm(
                handle,
                streamId,
                baseAddress,
                samples.count,
                flags,
                timestampMs
            )
            switch resultCode {
            case 0: return .sent
            case 1: return .dtxSuppressed
            default: return .failed(resultCode)
            }
        #else
            return .failed(-1)
        #endif
    }

    static func withAlignedPCM16Samples<Result>(
        from pcmData: Data,
        _ body: (UnsafeBufferPointer<Int16>) -> Result
    ) -> Result? {
        guard !pcmData.isEmpty, pcmData.count.isMultiple(of: MemoryLayout<Int16>.size) else {
            return nil
        }
        let sampleCount = pcmData.count / MemoryLayout<Int16>.size
        return pcmData.withUnsafeBytes { rawBytes -> Result? in
            guard let baseAddress = rawBytes.baseAddress else { return nil }
            if Int(bitPattern: baseAddress).isMultiple(of: MemoryLayout<Int16>.alignment) {
                let samples = rawBytes.bindMemory(to: Int16.self)
                guard let typedBase = samples.baseAddress else { return nil }
                return body(UnsafeBufferPointer(start: typedBase, count: sampleCount))
            }
            var aligned = [Int16](repeating: 0, count: sampleCount)
            aligned.withUnsafeMutableBytes { destination in
                destination.copyMemory(from: rawBytes)
            }
            return aligned.withUnsafeBufferPointer { buffer in
                body(buffer)
            }
        }
    }

    func pushCapturePCM(
        streamId: UInt32,
        pcmData: Data,
        flags: UInt8 = 0,
        timestampMs: UInt32
    ) -> XopcVoicePushResult {
        Self.withAlignedPCM16Samples(from: pcmData) { samples in
            pushCapturePCM(
                streamId: streamId,
                samples: samples,
                flags: flags,
                timestampMs: timestampMs
            )
        } ?? .failed(-1)
    }

    func pollPlaybackPCM(into buffer: UnsafeMutableBufferPointer<Int16>) -> XopcVoicePlaybackFrame? {
        #if canImport(XopcLinkFFI)
            guard let handle = currentHandle(),
                  let baseAddress = buffer.baseAddress,
                  !buffer.isEmpty
            else { return nil }
            var outStreamId: UInt32 = 0
            var outPlayedMs: UInt32 = 0
            var outStateRaw: UInt8 = 0
            let written = xopc_voice_poll_playback_pcm(
                handle,
                baseAddress,
                buffer.count,
                &outStreamId,
                &outPlayedMs,
                &outStateRaw
            )
            guard written >= 0 else { return nil }
            return XopcVoicePlaybackFrame(
                samplesWritten: Int(written),
                streamId: outStreamId,
                playedMs: outPlayedMs,
                state: XopcVoicePlaybackState(rawValue: outStateRaw) ?? .silence
            )
        #else
            return nil
        #endif
    }

    @discardableResult
    func bargeInFade(streamId: UInt32, fadeMs: UInt16 = 15) -> UInt32 {
        #if canImport(XopcLinkFFI)
            guard let handle = currentHandle() else { return 0 }
            return xopc_voice_barge_in_fade(handle, streamId, fadeMs)
        #else
            return 0
        #endif
    }

    @discardableResult
    func updateEpoch(_ newEpoch: UInt16) -> Bool {
        #if canImport(XopcLinkFFI)
            guard let handle = currentHandle() else { return false }
            return xopc_voice_update_epoch(handle, newEpoch) == 0
        #else
            return false
        #endif
    }

    func statsSnapshot() -> XopcVoiceMediaStatsSnapshot? {
        #if canImport(XopcLinkFFI)
            guard let handle = currentHandle() else { return nil }
            let json = Self.consumeFFIString(xopc_voice_get_stats_json(handle))
            return try? XopcVoiceMediaStatsSnapshot.decodeStatsJSON(json)
        #else
            return nil
        #endif
    }

    func close() {
        lock.lock()
        let taken = voiceHandle
        voiceHandle = nil
        lock.unlock()
        #if canImport(XopcLinkFFI)
            if let taken {
                xopc_voice_close(taken)
            }
        #else
            _ = taken
        #endif
    }
}
