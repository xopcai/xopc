package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserManagedInputEvents
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.NormalizedRect
import ai.xopc.mobile.gateway.RemoteFocusInfo
import ai.xopc.mobile.gateway.browserTakeoverChannelId
import ai.xopc.mobile.gateway.isBrowserTakeoverPush
import ai.xopc.mobile.gateway.isBrowserTakeoverTarget
import ai.xopc.mobile.gateway.isSensitiveFinancialOrigin
import ai.xopc.mobile.gateway.parseBrowserPreviewStatus
import ai.xopc.mobile.gateway.parseBrowserVaultLogin
import ai.xopc.mobile.gateway.parseRemoteFocusInfo
import ai.xopc.mobile.gateway.vaultLease
import androidx.compose.ui.unit.IntSize
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserPreviewUnitTest {
  @Test fun vaultRequiresAnActivePrivateLease() {
    val status = parseBrowserPreviewStatus(JSONObject(
      """{"available":true,"mode":"managed","ownControl":true,"controlEpoch":4,"vaultOrigin":"https://example.test"}""",
    ))
    assertEquals("https://example.test", status.vaultLease("qa", "phone")?.origin)
    assertNull(status.copy(privacyPaused = true).vaultLease("qa", "phone"))
    assertNull(status.copy(controlEpoch = 0).vaultLease("qa", "phone"))
    assertNull(status.copy(ownControl = false).vaultLease("qa", "phone"))
  }

  @Test fun parsesAssistanceVaultAvailabilityAndFormHintsForChatFirstLogin() {
    val status = parseBrowserPreviewStatus(JSONObject(
      """{"available":true,"mode":"extension","status":"needs_user","assistanceId":"wait-12306","assistanceCategory":"login","assistanceVaultAvailable":true,"assistanceFormHints":{"hasPasswordInput":true,"hasOtpInput":false,"hasQrLoginCue":true},"url":"https://kyfw.12306.cn/otn/leftTicket/init"}""",
    ))
    assertTrue(status.assistanceVaultAvailable)
    assertEquals(true, status.assistanceFormHints?.hasPasswordInput)
    assertEquals(false, status.assistanceFormHints?.hasOtpInput)
    assertEquals(true, status.assistanceFormHints?.hasQrLoginCue)
    assertEquals("需要你登录 kyfw.12306.cn", resolveBrowserCardHeading(status, "kyfw.12306.cn"))
    assertTrue(resolveBrowserCardSubtitle(status, "kyfw.12306.cn", "").contains("密码本"))
  }


  @Test
  fun browserOutcomeStaysWithItsOriginalTurnAfterAnotherMessage() {
    val status = parseBrowserPreviewStatus(JSONObject("""{"available":false,"outcome":"completed","runId":"browser-run"}"""))
    val prompt = ConversationMessage("prompt", "user", "Read the fixture page", turnId = "browser-run")
    val reply = ConversationMessage("reply", "assistant", "Done", turnId = "browser-run", renderId = "original-reply")
    val followUp = ConversationMessage("follow-up", "user", "Summarize this", turnId = "new-run")
    assertEquals(reply.renderId, browserActivityMessageId(listOf(prompt, reply, followUp), status.runId))
    assertEquals(prompt.renderId, browserActivityMessageId(listOf(prompt, followUp), status.runId))
    assertNull(browserActivityMessageId(listOf(followUp), status.runId))
  }

  @Test
  fun recognizesGatewayBrowserWaitNotification() {
    assertTrue(JSONObject("""{"kind":"chat","conversationId":"conv-1","browserWaitId":"wait-1"}""").isBrowserTakeoverTarget())
    assertTrue(JSONObject("""{"kind":"browser_takeover","conversationId":"conv-1"}""").isBrowserTakeoverTarget())
    assertFalse(JSONObject("""{"kind":"chat","conversationId":"conv-1"}""").isBrowserTakeoverTarget())
  }

  @Test
  fun chromeWaitingShowsSourceDeviceHintWithoutManagedActions() {
    val chromeWaiting = parseBrowserPreviewStatus(JSONObject("""{"available":true,"mode":"extension","status":"needs_user"}"""))
    assertTrue(shouldShowBrowserTakeoverBanner(chromeWaiting, hasManagedActions = false))
    assertFalse(shouldShowBrowserTakeoverBanner(chromeWaiting.copy(status = "running"), hasManagedActions = false))
    assertFalse(shouldShowBrowserTakeoverBanner(chromeWaiting.copy(mode = "managed"), hasManagedActions = false))
    assertTrue(shouldShowBrowserTakeoverBanner(chromeWaiting.copy(mode = "managed"), hasManagedActions = true))
  }

  @Test
  fun normalizedImagePointMapsUnzoomedExactFitAndLetterbox() {
    // Exact fit 400x800
    val center = normalizedImagePoint(IntSize(400, 800), 400, 800, 200f, 400f)
    assertNotNull(center)
    assertEquals(0.5, center!!.first, 1e-6)
    assertEquals(0.5, center.second, 1e-6)

    // 16:9 desktop (1280x720) inside 400x800 portrait box -> drawW=400, drawH=225, offsetY=287.5
    val topBarOutside = normalizedImagePoint(IntSize(400, 800), 1280, 720, 200f, 100f)
    assertNull(topBarOutside)

    val topBarClamped = normalizedImagePoint(IntSize(400, 800), 1280, 720, 200f, 100f, clampToBounds = true)
    assertNotNull(topBarClamped)
    assertEquals(0.5, topBarClamped!!.first, 1e-6)
    assertEquals(0.0, topBarClamped.second, 1e-6)

    val topLeftContent = normalizedImagePoint(IntSize(400, 800), 1280, 720, 0f, 287.5f)
    assertNotNull(topLeftContent)
    assertEquals(0.0, topLeftContent!!.first, 1e-5)
    assertEquals(0.0, topLeftContent.second, 1e-5)

    val bottomRightContent = normalizedImagePoint(IntSize(400, 800), 1280, 720, 400f, 512.5f)
    assertNotNull(bottomRightContent)
    assertEquals(1.0, bottomRightContent!!.first, 1e-5)
    assertEquals(1.0, bottomRightContent.second, 1e-5)
  }

  @Test
  fun normalizedImagePointInvertsZoomAndPanExactly() {
    val box = IntSize(400, 800)
    // Exact-aspect content zoomed 2x with no pan
    val zoomedCenter = normalizedImagePoint(box, 400, 800, 200f, 400f, scale = 2f, panX = 0f, panY = 0f)
    assertNotNull(zoomedCenter)
    assertEquals(0.5, zoomedCenter!!.first, 1e-6)
    assertEquals(0.5, zoomedCenter.second, 1e-6)

    // Touch at (300, 400) under 2x zoom -> unzoomedX = (300 - 200)/2 + 200 = 250 -> relX = 0.625
    val zoomedRight = normalizedImagePoint(box, 400, 800, 300f, 400f, scale = 2f, panX = 0f, panY = 0f)
    assertNotNull(zoomedRight)
    assertEquals(0.625, zoomedRight!!.first, 1e-6)
    assertEquals(0.5, zoomedRight.second, 1e-6)

    // Round-trip a tiny link at normalized (0.85, 0.20) on a letterboxed 1280x720 desktop page at 3x zoom + pan!
    val scale = 3f
    val panX = -180f
    val panY = 65f
    val drawW = 400f
    val drawH = 400f / (1280f / 720f) // 225f
    val offsetY = (800f - drawH) / 2f // 287.5f
    val targetRelX = 0.85f
    val targetRelY = 0.20f
    val unzoomedX = targetRelX * drawW
    val unzoomedY = offsetY + targetRelY * drawH
    // Forward transform matching Compose graphicsLayer (TransformOrigin.Center)
    val screenX = (unzoomedX - box.width / 2f) * scale + box.width / 2f + panX
    val screenY = (unzoomedY - box.height / 2f) * scale + box.height / 2f + panY

    val inverted = normalizedImagePoint(box, 1280, 720, screenX, screenY, scale = scale, panX = panX, panY = panY)
    assertNotNull(inverted)
    assertEquals(targetRelX.toDouble(), inverted!!.first, 1e-5)
    assertEquals(targetRelY.toDouble(), inverted.second, 1e-5)
  }

  @Test
  fun clampViewportPanBoundsPanToScaledMargins() {
    val box = IntSize(400, 800)
    assertEquals(0f to 0f, clampViewportPan(box, 1f, 50f, -50f))
    // At 2x zoom: maxX = 400 * 1 / 2 = 200, maxY = 800 * 1 / 2 = 400
    assertEquals(200f to -400f, clampViewportPan(box, 2f, 999f, -999f))
    assertEquals(-75f to 120f, clampViewportPan(box, 2f, -75f, 120f))
  }

  @Test
  fun parseBrowserPreviewStatusReadsWebRtcViewportPresetDprAndFocus() {
    val json = JSONObject(
      """
      {
        "available": true,
        "mode": "managed",
        "interactive": true,
        "webrtcAvailable": true,
        "status": "human",
        "assistanceId": "wait-123",
        "reason": "Sign in to continue",
        "url": "https://accounts.example.com/login?next=/home",
        "title": "Sign in",
        "viewport": {
          "width": 390,
          "height": 844,
          "version": 3,
          "dpr": 2,
          "preset": "mobile"
        },
        "ownControl": true,
        "controlOwner": "Pixel 9",
        "controlEpoch": 4,
        "privacyPaused": false,
        "focus": {
          "editable": true,
          "inputType": "password",
          "autocomplete": "current-password",
          "rect": { "x": 0.1, "y": 0.42, "width": 0.8, "height": 0.06 }
        }
      }
      """.trimIndent(),
    )

    val parsed = parseBrowserPreviewStatus(json)
    assertTrue(parsed.available)
    assertEquals("managed", parsed.mode)
    assertTrue(parsed.interactive)
    assertTrue(parsed.webrtcAvailable)
    assertEquals("human", parsed.status)
    assertEquals("wait-123", parsed.assistanceId)
    assertEquals("Sign in to continue", parsed.reason)
    assertEquals("https://accounts.example.com/login?next=/home", parsed.url)
    assertEquals("Sign in", parsed.title)
    assertEquals(390, parsed.viewportWidth)
    assertEquals(844, parsed.viewportHeight)
    assertEquals("mobile", parsed.viewportPreset)
    assertEquals(2, parsed.viewportDpr)
    assertTrue(parsed.ownControl)
    assertEquals("Pixel 9", parsed.controlOwner)
    assertEquals(4, parsed.controlEpoch)
    assertFalse(parsed.privacyPaused)
    assertEquals(
      RemoteFocusInfo(
        editable = true,
        inputType = "password",
        autocomplete = "current-password",
        rect = NormalizedRect(0.1, 0.42, 0.8, 0.06),
      ),
      parsed.focus,
    )
  }

  @Test
  fun parseBrowserPreviewStatusProvidesSensibleDefaultsWhenFieldsOmitted() {
    val parsed = parseBrowserPreviewStatus(JSONObject().put("available", false))
    assertFalse(parsed.available)
    assertEquals("extension", parsed.mode)
    assertFalse(parsed.webrtcAvailable)
    assertEquals(1280, parsed.viewportWidth)
    assertEquals(720, parsed.viewportHeight)
    assertEquals("desktop", parsed.viewportPreset)
    assertEquals(1, parsed.viewportDpr)
    assertNull(parsed.focus)
    assertNull(parseRemoteFocusInfo(null))
  }

  @Test
  fun inputEventBuildersIncludeInputModeAndClampCoordinates() {
    val touchClick = BrowserManagedInputEvents.pointer("click", 1.5, -0.2, inputMode = "touch")
    assertEquals("pointer", touchClick.getString("kind"))
    assertEquals("click", touchClick.getString("phase"))
    assertEquals(1.0, touchClick.getDouble("x"), 1e-6)
    assertEquals(0.0, touchClick.getDouble("y"), 1e-6)
    assertEquals("touch", touchClick.getString("inputMode"))

    val mouseMove = BrowserManagedInputEvents.pointer("move", 0.4, 0.6, inputMode = "mouse")
    assertEquals("mouse", mouseMove.getString("inputMode"))

    val wheel = BrowserManagedInputEvents.wheel(0.5, 0.5, 5000.0, -5000.0)
    assertEquals(2000.0, wheel.getDouble("deltaX"), 1e-6)
    assertEquals(-2000.0, wheel.getDouble("deltaY"), 1e-6)

    assertNull(BrowserManagedInputEvents.text(""))
    val longText = BrowserManagedInputEvents.text("a".repeat(2000))
    assertEquals(1024, longText!!.getString("text").length)
  }

  @Test
  fun trustedHostAndResponsiveAspectRatioHelpersWork() {
    assertEquals("accounts.google.com", extractTrustedHost("https://accounts.google.com/v3/signin?foo=bar"))
    assertEquals("127.0.0.1:8080", extractTrustedHost("http://127.0.0.1:8080/test"))
    assertEquals(390f / 844f, responsivePreviewAspectRatio(390, 844, "mobile"), 1e-4f)
    assertEquals(16f / 9f, responsivePreviewAspectRatio(1280, 720, "desktop"), 1e-4f)
    assertEquals(9f / 19.5f, responsivePreviewAspectRatio(0, 0, "mobile"), 1e-4f)
  }

  @Test
  fun parseBrowserPreviewStatusDecodesPlaybookControlAndAssistanceFields() {
    val parsed = parseBrowserPreviewStatus(
      JSONObject(
        """
        {
          "available": true,
          "mode": "extension",
          "status": "needs_user",
          "assistanceCategory": "login",
          "assistanceStatus": "open",
          "approvalPending": true,
          "takeoverPending": true,
          "sourceDevice": "MacBook Pro",
          "stopped": false,
          "url": "https://drive.beichen.cn/billing"
        }
        """.trimIndent(),
      ),
    )
    assertEquals("login", parsed.assistanceCategory)
    assertEquals("open", parsed.assistanceStatus)
    assertTrue(parsed.approvalPending)
    assertTrue(parsed.takeoverPending)
    assertEquals("MacBook Pro", parsed.sourceDevice)
    assertFalse(parsed.stopped)
  }

  @Test
  fun parseBrowserVaultLoginParsesPolicyOriginAndFinancialProtection() {
    val normal = parseBrowserVaultLogin(
      JSONObject(
        """
        {
          "id": "v1",
          "label": "财务主账号",
          "usernameHint": "fin***@beichen.cn",
          "hasTotp": true,
          "origin": "https://drive.beichen.cn",
          "policy": "auto",
          "sensitiveOrigin": false
        }
        """.trimIndent(),
      ),
    )
    assertEquals("https://drive.beichen.cn", normal.origin)
    assertEquals("auto", normal.policy)
    assertFalse(normal.sensitiveOrigin)

    val bank = parseBrowserVaultLogin(
      JSONObject(
        """
        {
          "id": "v2",
          "label": "企业对公账户",
          "usernameHint": "tre***@beichen.cn",
          "hasTotp": true,
          "origin": "https://ebank.xinghe.cn",
          "policy": "auto",
          "sensitiveOrigin": true
        }
        """.trimIndent(),
      ),
    )
    assertTrue(bank.sensitiveOrigin)
    assertEquals("manual_only", bank.policy)
    assertTrue(isSensitiveFinancialOrigin("https://auth.alipay.com"))
    assertTrue(isSensitiveFinancialOrigin("https://ebank.xinghe.cn"))
    assertFalse(isSensitiveFinancialOrigin("https://drive.beichen.cn"))
  }

  @Test
  fun playbookBrowserCardHeadingsAndLabelsMatchScenarios() {
    val running = parseBrowserPreviewStatus(JSONObject("""{"available":true,"mode":"managed","status":"running","url":"https://drive.beichen.cn/billing"}"""))
    assertEquals("正在处理 drive.beichen.cn", resolveBrowserCardHeading(running, "drive.beichen.cn"))

    val needsLogin = running.copy(status = "needs_user", assistanceCategory = "login")
    assertEquals("需要你登录 drive.beichen.cn", resolveBrowserCardHeading(needsLogin, "drive.beichen.cn"))
    assertEquals("去登录", resolveBrowserTakeoverPrimaryLabel(needsLogin))

    val needsForm = running.copy(status = "needs_user", assistanceCategory = "form")
    assertEquals("需要你补充填写 drive.beichen.cn", resolveBrowserCardHeading(needsForm, "drive.beichen.cn"))
    assertEquals("去填写", resolveBrowserTakeoverPrimaryLabel(needsForm))

    val chromeLogin = running.copy(mode = "extension", status = "needs_user", assistanceCategory = "login")
    assertEquals("请在电脑 Chrome 中登录 drive.beichen.cn", resolveBrowserCardHeading(chromeLogin, "drive.beichen.cn"))
    assertEquals(
      "任务运行在你电脑的 Chrome 中，在电脑登录后这里会自动同步",
      resolveBrowserCardSubtitle(chromeLogin, "drive.beichen.cn", ""),
    )

    val human = running.copy(status = "human")
    assertEquals("你正在操作 drive.beichen.cn", resolveBrowserCardHeading(human, "drive.beichen.cn"))

    val privacy = running.copy(privacyPaused = true)
    assertEquals("画面已自动隐藏", resolveBrowserCardHeading(privacy, "drive.beichen.cn"))
    assertEquals("另一台设备正在操作 drive.beichen.cn", resolveBrowserCardSubtitle(privacy, "drive.beichen.cn", ""))

    assertEquals("已停止任务", resolveBrowserCardHeading(running.copy(outcome = "stopped"), "drive.beichen.cn"))
    assertEquals("已完成", resolveBrowserCardHeading(running.copy(outcome = "completed"), "drive.beichen.cn"))
  }

  @Test
  fun recognizesBrowserTakeoverPushMetadataForHighImportanceChannel() {
    assertTrue(isBrowserTakeoverPush(mapOf("kind" to "browser_takeover"), ""))
    assertTrue(isBrowserTakeoverPush(mapOf("channel" to browserTakeoverChannelId), ""))
    assertTrue(isBrowserTakeoverPush(mapOf("browserWaitId" to "wait-123"), ""))
    assertFalse(isBrowserTakeoverPush(mapOf("kind" to "chat"), ""))
    assertEquals("每次询问", vaultPolicyLabel("ask"))
    assertEquals("仅手动", vaultPolicyLabel("manual_only"))
    assertEquals("自动填", vaultPolicyLabel("auto"))
  }

  @Test
  fun computeFocusedViewportPanYKeepsZoomedInputVisible() {
    val box = IntSize(400, 800)
    // Unzoomed stays untouched
    val bottomFocus = RemoteFocusInfo(
      editable = true,
      inputType = "password",
      autocomplete = "current-password",
      rect = NormalizedRect(0.1, 0.85, 0.8, 0.06),
    )
    assertEquals(0f, computeFocusedViewportPanY(box, 400, 800, 1f, 0f, bottomFocus), 1e-4f)

    // At 2x zoom with panY=0, y=0.88 maps to (704 - 400)*2 + 400 = 1008 (below box bottom 800);
    // pan should shift upward (negative) within clamped [-400, 400] bounds.
    val shifted = computeFocusedViewportPanY(box, 400, 800, 2f, 0f, bottomFocus)
    assertTrue("Expected negative panY to reveal bottom input, got $shifted", shifted < -200f && shifted >= -400f)

    // Non-editable focus does not shift pan
    assertEquals(15f, computeFocusedViewportPanY(box, 400, 800, 2f, 15f, bottomFocus.copy(editable = false)), 1e-4f)
  }
}
