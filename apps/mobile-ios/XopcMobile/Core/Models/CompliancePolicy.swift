import Foundation

enum AigcCreationKind: String, Codable, Sendable, Equatable {
    case generate
    case synthesize
}

struct ComplianceIdentityPolicy: Codable, Sendable, Equatable {
    var contentProducer: String
    var contentPropagator: String
    var reservedCode1: String?
    var reservedCode2: String?

    static let `default` = ComplianceIdentityPolicy(
        contentProducer: "xopc",
        contentPropagator: "xopc-share"
    )
}

struct ComplianceMediaPolicy: Codable, Sendable, Equatable {
    var preferUpstreamWatermark: Bool
    var preserveUpstreamMetadata: Bool
    var embedImplicitMetadata: String
    var explicitPreviewBadge: Bool
    var explicitDownloadWatermark: Bool
    var distinguishSynthesisFromGeneration: Bool

    static let `default` = ComplianceMediaPolicy(
        preferUpstreamWatermark: false,
        preserveUpstreamMetadata: false,
        embedImplicitMetadata: "off",
        explicitPreviewBadge: false,
        explicitDownloadWatermark: false,
        distinguishSynthesisFromGeneration: false
    )
}

struct ComplianceSharePolicy: Codable, Sendable, Equatable {
    var explicitBanner: Bool
    var propagatorMetadataOnDownload: Bool
    var unmodifiedExportImplicitMetadata: Bool

    static let `default` = ComplianceSharePolicy(
        explicitBanner: false,
        propagatorMetadataOnDownload: false,
        unmodifiedExportImplicitMetadata: false
    )
}

struct ComplianceChatPolicy: Codable, Sendable, Equatable {
    var persistentNotice: String
    var backgroundNotificationTag: Bool
    var preserveOnCancelled: Bool
    var distinguishVerbatimQuotes: Bool
    var minContrastRatio: Double

    static let `default` = ComplianceChatPolicy(
        persistentNotice: "off",
        backgroundNotificationTag: false,
        preserveOnCancelled: false,
        distinguishVerbatimQuotes: false,
        minContrastRatio: 4.5
    )
}

struct ComplianceOfficePolicy: Codable, Sendable, Equatable {
    var fullGenerationBadge: Bool
    var partialAssistIndicator: Bool
    var exemptMechanicalActions: Bool

    static let `default` = ComplianceOfficePolicy(
        fullGenerationBadge: false,
        partialAssistIndicator: false,
        exemptMechanicalActions: true
    )
}

struct ComplianceVoicePolicy: Codable, Sendable, Equatable {
    var screenBadge: Bool
    var audioOnlyCue: String
    var audioCueFrequencyHz: Double
    var audioCueUnitMs: Double
    var audioCueRelativeDb: Double

    static let `default` = ComplianceVoicePolicy(
        screenBadge: false,
        audioOnlyCue: "off",
        audioCueFrequencyHz: 800,
        audioCueUnitMs: 120,
        audioCueRelativeDb: -1.5
    )
}

struct ComplianceInboundPolicy: Codable, Sendable, Equatable {
    var inspectAigcMetadata: Bool
    var surfaceProvenanceHint: Bool

    static let `default` = ComplianceInboundPolicy(
        inspectAigcMetadata: false,
        surfaceProvenanceHint: false
    )
}

struct CompliancePolicySnapshot: Codable, Sendable, Equatable {
    var configuredProfile: String
    var profile: String
    var source: String
    var locked: Bool
    var identity: ComplianceIdentityPolicy
    var media: ComplianceMediaPolicy
    var share: ComplianceSharePolicy
    var chat: ComplianceChatPolicy
    var office: ComplianceOfficePolicy
    var voice: ComplianceVoicePolicy
    var inbound: ComplianceInboundPolicy

    static let `default` = CompliancePolicySnapshot(
        configuredProfile: "auto",
        profile: "off",
        source: "default",
        locked: false,
        identity: .default,
        media: .default,
        share: .default,
        chat: .default,
        office: .default,
        voice: .default,
        inbound: .default
    )

    func formatMediaLabel(kind: AigcCreationKind, isChinese: Bool) -> String {
        let isSynthesis = kind == .synthesize && media.distinguishSynthesisFromGeneration
        if isChinese {
            return isSynthesis ? "AI 合成" : "AI 生成"
        }
        return isSynthesis ? "AI-synthesized" : "AI-generated"
    }
}

struct ComplianceProfileOption: Codable, Sendable, Equatable, Identifiable {
    var id: String
    var label: String
    var description: String
}

struct ComplianceConfigState: Codable, Sendable, Equatable {
    var profile: String
    var identity: ComplianceIdentityPatch
    var effective: CompliancePolicySnapshot
    var locked: Bool
    var source: String
    var availableProfiles: [ComplianceProfileOption]

    static let `default` = ComplianceConfigState(
        profile: "auto",
        identity: ComplianceIdentityPatch(),
        effective: .default,
        locked: false,
        source: "default",
        availableProfiles: [
            ComplianceProfileOption(
                id: "auto",
                label: "Auto",
                description: "Off by default for local installs; xopc Cloud deployments auto-select by region (GB 45438 in China, Minimal elsewhere)."
            ),
            ComplianceProfileOption(
                id: "cn-gb45438",
                label: "China GB 45438",
                description: "Full explicit labels, implicit GB 45438 metadata, and lockscreen audio cues."
            ),
            ComplianceProfileOption(
                id: "minimal",
                label: "Minimal",
                description: "Subtle chat disclosure and preview badges without noisy notifications."
            ),
            ComplianceProfileOption(
                id: "off",
                label: "Off",
                description: "Disable compliance disclosures and implicit metadata embedding."
            )
        ]
    )
}

struct ComplianceIdentityPatch: Codable, Sendable, Equatable {
    var contentProducer: String?
    var contentPropagator: String?
    var reservedCode1: String?
    var reservedCode2: String?
}

/// Pure-Swift TC260 Intelligent Dialogue §8.2b 800Hz "AI" Morse cue WAV synthesizer.
enum AigcAudioCueSynth {
    private static let sampleRate: Int = 16000

    static func buildMorseAiWav(
        frequencyHz: Double = 800,
        unitMs: Double = 120,
        relativeDb: Double = -1.5
    ) -> Data {
        let freq = min(1000, max(600, frequencyHz))
        let unit = min(150, max(100, unitMs)) / 1000.0
        let clampedDb = min(0, max(-3, relativeDb))
        let amplitude = 0.28 * pow(10.0, clampedDb / 20.0)

        // Morse "AI": dot(1t) gap(1t) dash(3t) letter-gap(3t) dot(1t) gap(1t) dot(1t) tail(1t)
        let segments: [(Bool, Double)] = [
            (true, 1), (false, 1), (true, 3),
            (false, 3),
            (true, 1), (false, 1), (true, 1),
            (false, 1)
        ]

        let rampSamples = max(1, Int(Double(sampleRate) * 0.01))
        var pcm = Data()
        for (tone, units) in segments {
            let count = max(1, Int(Double(sampleRate) * unit * units))
            for idx in 0 ..< count {
                let sample: Int16
                if tone {
                    let phase = 2.0 * Double.pi * freq * Double(idx) / Double(sampleRate)
                    let fadeIn = idx < rampSamples ? 0.5 * (1.0 - cos(Double.pi * Double(idx) / Double(rampSamples))) : 1.0
                    let fromEnd = count - 1 - idx
                    let fadeOut = fromEnd < rampSamples ? 0.5 * (1.0 - cos(Double.pi * Double(fromEnd) / Double(rampSamples))) : 1.0
                    let value = sin(phase) * amplitude * min(fadeIn, fadeOut)
                    sample = Int16(max(-32767.0, min(32767.0, value * 32767.0)))
                } else {
                    sample = 0
                }
                var little = sample.littleEndian
                withUnsafeBytes(of: &little) { pcm.append(contentsOf: $0) }
            }
        }

        return wrapWavHeader(pcm: pcm, sampleRate: UInt32(sampleRate))
    }

    private static func wrapWavHeader(pcm: Data, sampleRate: UInt32) -> Data {
        var data = Data()
        let byteRate = sampleRate * 2
        let blockAlign: UInt16 = 2
        let bitsPerSample: UInt16 = 16
        let dataSize = UInt32(pcm.count)
        let chunkSize = 36 + dataSize

        data.append("RIFF".data(using: .ascii)!)
        appendLE(&data, chunkSize)
        data.append("WAVE".data(using: .ascii)!)
        data.append("fmt ".data(using: .ascii)!)
        appendLE(&data, UInt32(16))
        appendLE(&data, UInt16(1))
        appendLE(&data, UInt16(1))
        appendLE(&data, sampleRate)
        appendLE(&data, byteRate)
        appendLE(&data, blockAlign)
        appendLE(&data, bitsPerSample)
        data.append("data".data(using: .ascii)!)
        appendLE(&data, dataSize)
        data.append(pcm)
        return data
    }

    private static func appendLE(_ data: inout Data, _ value: some FixedWidthInteger) {
        var little = value.littleEndian
        withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
    }
}
