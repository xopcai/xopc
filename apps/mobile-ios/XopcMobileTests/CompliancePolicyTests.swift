import Foundation
import XCTest
@testable import XopcMobile

final class CompliancePolicyTests: XCTestCase {
    func testDecodesGatewayComplianceConfigEnvelope() throws {
        let json = """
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
        let state = try JSONDecoder().decode(ComplianceConfigState.self, from: Data(json.utf8))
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
}
