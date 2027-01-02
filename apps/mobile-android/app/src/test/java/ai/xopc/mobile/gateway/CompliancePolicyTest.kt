package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CompliancePolicyTest {
  @Test
  fun parsesGatewayConfigEnvelopeAndDistinguishesMediaLabels() {
    val json = """
      {
        "ok": true,
        "payload": {
          "config": {
            "compliance": {
              "profile": "auto",
              "locked": false,
              "source": "platform_region",
              "availableProfiles": [
                { "id": "auto", "label": "Auto", "description": "Auto" },
                { "id": "cn-gb45438", "label": "China GB 45438", "description": "CN" }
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
                "share": { "explicitBanner": true, "propagatorMetadataOnDownload": true, "unmodifiedExportImplicitMetadata": true },
                "chat": { "persistentNotice": "prominent", "backgroundNotificationTag": true, "preserveOnCancelled": true, "distinguishVerbatimQuotes": true, "minContrastRatio": 4.5 },
                "office": { "fullGenerationBadge": true, "partialAssistIndicator": true, "exemptMechanicalActions": true },
                "voice": { "screenBadge": true, "audioOnlyCue": "morse-ai", "audioCueFrequencyHz": 800, "audioCueUnitMs": 120, "audioCueRelativeDb": -1.5 },
                "inbound": { "inspectAigcMetadata": true, "surfaceProvenanceHint": true }
              }
            }
          }
        }
      }
    """.trimIndent()

    val parsed = ComplianceConfigParser.parseFromConfigResponse(json)
    assertNotNull(parsed)
    val state = parsed!!
    assertEquals("cn-gb45438", state.effective.profile)
    assertEquals("prominent", state.effective.chat.persistentNotice)
    assertEquals("morse-ai", state.effective.voice.audioOnlyCue)
    assertEquals("AI 生成", state.effective.formatMediaLabel(AigcCreationKind.Generate, isZh = true))
    assertEquals("AI 合成", state.effective.formatMediaLabel(AigcCreationKind.Synthesize, isZh = true))
    assertEquals("AI-synthesized", state.effective.formatMediaLabel(AigcCreationKind.Synthesize, isZh = false))
  }

  @Test
  fun synthesizesNonEmptyMorseAiPcm16Buffer() {
    val pcm = AigcMorseCuePlayer.synthesizePcm16(frequencyHz = 800.0, unitMs = 120.0, relativeDb = -1.5)
    assertTrue(pcm.size > 16_000)
    assertTrue(pcm.any { it != 0.toShort() })
  }

  @Test
  fun coldStartDefaultIsOff() {
    val defaults = ComplianceConfigState().effective
    assertEquals("off", defaults.profile)
    assertEquals("off", defaults.chat.persistentNotice)
    assertEquals("off", defaults.media.embedImplicitMetadata)
    assertEquals(false, defaults.media.explicitPreviewBadge)
  }

  @Test
  fun classifiesHttp403AndMissingAdminScopeAsReadOnly() {
    assertTrue(isComplianceForbiddenError(GatewayHttpException(403, "Forbidden", "Missing required scope: gateway.admin")))
    assertTrue(isComplianceForbiddenError(IllegalStateException("Gateway HTTP 403:Forbidden: Missing required scope: gateway.admin")))
    assertFalse(isComplianceForbiddenError(GatewayHttpException(500, "Internal", "Server error")))
    assertFalse(isComplianceForbiddenError(IllegalStateException("Network timeout")))
  }
}
