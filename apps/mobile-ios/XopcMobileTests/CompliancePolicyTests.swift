import Foundation
import XCTest
@testable import XopcMobile

final class CompliancePolicyTests: XCTestCase {
    private static let sampleConfigEnvelopeJSON = """
    {
      "profile": "auto",
      "locked": false,
      "source": "platform_region",
      "identity": { "contentProducer": "xopc", "contentPropagator": "xopc-share" },
      "availableProfiles": [
        { "id": "auto", "label": "Auto", "description": "Auto mode" },
        { "id": "cn-gb45438", "label": "China GB 45438", "description": "CN mode" }
      ],
      "effective": {
        "configuredProfile": "auto",
        "profile": "cn-gb45438",
        "source": "platform_region",
        "locked": false,
        "identity": { "contentProducer": "xopc", "contentPropagator": "xopc-share" },
        "media": {
          "preferUpstreamWatermark": true,
          "preserveUpstreamMetadata": true,
          "embedImplicitMetadata": "all",
          "explicitPreviewBadge": true,
          "explicitDownloadWatermark": false,
          "distinguishSynthesisFromGeneration": true
        },
        "share": {
          "explicitBanner": true,
          "propagatorMetadataOnDownload": true,
          "unmodifiedExportImplicitMetadata": true
        },
        "chat": {
          "persistentNotice": "prominent",
          "backgroundNotificationTag": true,
          "preserveOnCancelled": true,
          "distinguishVerbatimQuotes": true,
          "minContrastRatio": 4.5
        },
        "office": {
          "fullGenerationBadge": true,
          "partialAssistIndicator": true,
          "exemptMechanicalActions": true
        },
        "voice": {
          "screenBadge": true,
          "audioOnlyCue": "morse-ai",
          "audioCueFrequencyHz": 800,
          "audioCueUnitMs": 120,
          "audioCueRelativeDb": -1.5
        },
        "inbound": {
          "inspectAigcMetadata": true,
          "surfaceProvenanceHint": true
        }
      }
    }
    """

    func testDecodesGatewayComplianceConfigEnvelope() throws {
        let state = try JSONDecoder().decode(ComplianceConfigState.self, from: Data(Self.sampleConfigEnvelopeJSON.utf8))
        XCTAssertEqual(state.effective.profile, "cn-gb45438")
        XCTAssertEqual(state.effective.chat.persistentNotice, "prominent")
        XCTAssertEqual(state.effective.voice.audioOnlyCue, "morse-ai")
        XCTAssertEqual(state.effective.formatMediaLabel(kind: .generate, isChinese: true), "AI 生成")
        XCTAssertEqual(state.effective.formatMediaLabel(kind: .synthesize, isChinese: true), "AI 合成")
        XCTAssertEqual(state.effective.formatMediaLabel(kind: .synthesize, isChinese: false), "AI-synthesized")
    }

    func testBuildsValidMorseAiWavHeaderAndPcmPayload() {
        let wav = AigcAudioCueSynth.buildMorseAiWav(frequencyHz: 800, unitMs: 120, relativeDb: -1.5)
        XCTAssertGreaterThan(wav.count, 44)
        XCTAssertEqual(String(data: wav.prefix(4), encoding: .ascii), "RIFF")
        XCTAssertEqual(String(data: wav.subdata(in: 8 ..< 12), encoding: .ascii), "WAVE")
        XCTAssertEqual(String(data: wav.subdata(in: 36 ..< 40), encoding: .ascii), "data")
    }

    func testColdStartDefaultIsOff() {
        XCTAssertEqual(CompliancePolicySnapshot.default.profile, "off")
        XCTAssertEqual(CompliancePolicySnapshot.default.chat.persistentNotice, "off")
        XCTAssertFalse(CompliancePolicySnapshot.default.media.explicitPreviewBadge)
        XCTAssertEqual(CompliancePolicySnapshot.default.media.embedImplicitMetadata, "off")
    }

    @MainActor
    func testClassifiesHttp403AsReadOnlyPermissionError() {
        XCTAssertTrue(ComplianceStore.isForbiddenError(GatewayClientError.http(statusCode: 403, message: "Missing required scope: gateway.admin")))
        XCTAssertTrue(ComplianceStore.isForbiddenError(GatewayClientError.server("Gateway HTTP 403:Forbidden: Missing required scope: gateway.admin")))
        XCTAssertFalse(ComplianceStore.isForbiddenError(GatewayClientError.http(statusCode: 500, message: "Internal error")))
        XCTAssertFalse(ComplianceStore.isForbiddenError(GatewayClientError.transport))
    }
}
