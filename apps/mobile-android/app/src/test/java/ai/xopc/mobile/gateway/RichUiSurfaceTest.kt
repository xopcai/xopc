package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.MCP_APP_ERR_APPROVAL_REQUIRED
import ai.xopc.mobile.ui.main.buildChatPreviewHtml
import ai.xopc.mobile.ui.main.buildMcpAppApprovalJsonRpcError
import ai.xopc.mobile.ui.main.buildMcpAppContextBody
import ai.xopc.mobile.ui.main.buildMcpAppToolCallBody
import ai.xopc.mobile.ui.main.chatPresentationMessages
import ai.xopc.mobile.ui.main.encodeRichUiPathSegment
import ai.xopc.mobile.ui.main.filterVisibleMessageTargets
import ai.xopc.mobile.ui.main.formatReceiptClock
import ai.xopc.mobile.ui.main.injectMcpAppBridgeIntoHtml
import ai.xopc.mobile.ui.main.isAllowedSandboxedWebViewUrl
import ai.xopc.mobile.ui.main.isSafeHttpsExternalUrl
import ai.xopc.mobile.ui.main.parseMcpAppApprovalError
import ai.xopc.mobile.ui.main.parseMcpAppJsonRpcId
import ai.xopc.mobile.ui.main.retainUnsavedLiveMessages
import java.io.File
import java.time.ZoneOffset
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RichUiSurfaceTest {

  private val validHashA = "a".repeat(64)
  private val validHashB = "b".repeat(64)
  private val conversationId = "11111111-1111-4111-8111-111111111111"

  @Test
  fun a2uiDeliveryAndSnapshotParseTitleDisplayModeCloseReasonAndLastSubmission() {
    val packet = """{"version":"v0.9","createSurface":{"surfaceId":"plan:1","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}"""
    val deliveries = JSONArray("""
      [{
        "version": 2,
        "operation": "created",
        "presentation": {
          "kind": "a2ui_surface",
          "surfaceId": "plan:1",
          "title": "Compare release plans",
          "preferredDisplayMode": "sidepane",
          "status": "active",
          "fallbackMarkdown": "Fallback summary",
          "messagesV09": [$packet]
        }
      }]
    """.trimIndent())

    val initial = ChatA2uiSurface.deliveries(deliveries).single()
    assertEquals("plan:1", initial.id)
    assertEquals("Compare release plans", initial.title)
    assertEquals("sidepane", initial.preferredDisplayMode)
    assertEquals("active", initial.status)
    assertNull(initial.closeReason)
    assertNull(initial.lastSubmission)
    assertEquals(1, initial.messages.size)

    val snapshotJson = JSONObject("""
      {
        "ok": true,
        "surface": {
          "surfaceId": "plan:1",
          "title": "Compare release plans",
          "preferredDisplayMode": "sidepane",
          "status": "submitted",
          "closeReason": null,
          "revision": 2,
          "fallbackMarkdown": "Fallback summary",
          "lastSubmission": {
            "actionId": "act-9",
            "actionName": "confirm_plan",
            "sourceComponentId": "btn-confirm",
            "summaryText": "Approved Plan B",
            "submittedAtMs": 1735689600000
          },
          "messagesV09": [$packet]
        }
      }
    """.trimIndent())

    val snap = ChatA2uiSurface.fromSnapshot(snapshotJson)
    assertNotNull(snap)
    val merged = initial.merge(snap!!)
    assertEquals("submitted", merged.status)
    assertNull(merged.closeReason)
    assertEquals(2, merged.revision)
    assertEquals("Compare release plans", merged.title)
    assertEquals("sidepane", merged.preferredDisplayMode)
    assertEquals("act-9", merged.lastSubmission?.actionId)
    assertEquals("confirm_plan", merged.lastSubmission?.actionName)
    assertEquals("btn-confirm", merged.lastSubmission?.sourceComponentId)
    assertEquals("Approved Plan B", merged.lastSubmission?.summaryText)
    assertEquals(1735689600000L, merged.lastSubmission?.submittedAtMs)
    assertEquals("00:00", formatReceiptClock(1735689600000L, ZoneOffset.UTC))
  }

  @Test
  fun a2uiStreamSupersededAndMergePreserveMetadataMonotonically() {
    val base = ChatA2uiSurface(
      id = "confirm-card",
      title = "Confirm rollout",
      preferredDisplayMode = "modal",
      fallback = "Confirm rollout",
      messages = listOf("""{"version":"v0.9","createSurface":{"surfaceId":"confirm-card"}}"""),
      revision = 1,
      status = "active",
    )
    val superseded = ChatA2uiSurface.stream(JSONObject("""
      {
        "kind": "a2ui_surface",
        "surfaceId": "confirm-card",
        "operation": "close",
        "revision": 2,
        "status": "closed",
        "closeReason": "superseded"
      }
    """.trimIndent()))!!

    val merged = mergeChatA2uiSurfaces(listOf(base), listOf(superseded)).single()
    assertEquals("closed", merged.status)
    assertEquals("superseded", merged.closeReason)
    assertEquals(2, merged.revision)
    assertEquals("Confirm rollout", merged.title)
    assertEquals("modal", merged.preferredDisplayMode)
    assertEquals(1, merged.messages.size)

    // Merging a stale lower-revision reload must not reopen the locked surface.
    val afterStaleReload = merged.merge(base.copy(revision = 0))
    assertEquals("closed", afterStaleReload.status)
    assertEquals("superseded", afterStaleReload.closeReason)
    assertEquals(2, afterStaleReload.revision)
  }

  @Test
  fun chatPreviewParsesBothInlinePreviewAndInlineChatPreviewDeliveriesAndMerges() {
    val deliveries = JSONArray("""
      [
        {
          "version": 2,
          "operation": "created",
          "presentation": {
            "kind": "inline_preview",
            "reference": { "kind": "chat_preview", "id": "preview-1", "title": "Budget Calculator" },
            "sourceHash": "$validHashA",
            "preferredHeight": 420
          }
        },
        {
          "version": 2,
          "operation": "updated",
          "presentation": {
            "kind": "inline_chat_preview",
            "reference": { "kind": "chat_preview", "id": "preview-1", "title": "Budget Calculator v2" },
            "sourceHash": "$validHashB",
            "preferredHeight": 900
          }
        },
        {
          "version": 2,
          "operation": "created",
          "presentation": {
            "kind": "inline_chat_preview",
            "reference": { "kind": "chat_preview", "id": "bad-hash", "title": "Invalid" },
            "sourceHash": "not-a-sha256",
            "preferredHeight": 360
          }
        }
      ]
    """.trimIndent())

    val parsed = ChatPreviewSurface.deliveries(deliveries)
    assertEquals(2, parsed.size)
    val merged = mergeChatPreviewSurfaces(listOf(parsed[0]), listOf(parsed[1])).single()
    assertEquals("preview-1", merged.id)
    assertEquals("Budget Calculator v2", merged.title)
    assertEquals(validHashB, merged.sourceHash)
    assertEquals(ChatPreviewSurface.MAX_HEIGHT, merged.preferredHeight)

    val revision = ChatPreviewRevision.parseResponse("""
      {
        "revision": {
          "previewId": "preview-1",
          "sourceHash": "$validHashB",
          "markup": "<div id='app'>Hello</div>",
          "styles": "body { padding: 8px; }</style><script>bad()</script>",
          "script": "console.log('</script>');",
          "createdAt": 1735689600000
        }
      }
    """.trimIndent())
    val html = buildChatPreviewHtml(revision, darkTheme = true, themeVariables = mapOf(
      "--color-surface-panel" to "#1B1F26",
      "--color-fg" to "#F4F6F8",
    ))
    assertTrue(html.contains("""data-theme="dark""""))
    assertTrue(html.contains("html{max-width:100%;overflow-x:auto}"))
    assertTrue(html.contains("Content-Security-Policy"))
    assertTrue(html.contains("connect-src 'none'"))
    assertTrue(html.contains("<\\/style"))
    assertTrue(html.contains("<\\/script"))
    assertFalse(html.contains("Authorization"))
  }

  @Test
  fun chatPreviewAndMcpAppFlowThroughRunStreamHistoryAndPresentationDeduplication() {
    val event = RunStreamEvent.parse(
      topic = "run:run-1",
      event = "tool_end",
      data = JSONObject("""
        {
          "runId": "run-1",
          "conversationId": "$conversationId",
          "payload": {
            "toolName": "xopc_use",
            "status": "success",
            "deliveries": [
              {
                "version": 2,
                "operation": "created",
                "presentation": {
                  "kind": "inline_chat_preview",
                  "reference": { "kind": "chat_preview", "id": "prev-9", "title": "Unit Converter" },
                  "sourceHash": "$validHashA",
                  "preferredHeight": 480
                }
              },
              {
                "version": 2,
                "operation": "created",
                "presentation": {
                  "kind": "mcp_app",
                  "surfaceId": "mcp:weather-1",
                  "serverName": "weather",
                  "toolName": "forecast_card",
                  "resourceUri": "ui://weather/forecast",
                  "title": "7-Day Forecast",
                  "preferredDisplayMode": "inline",
                  "preferredHeight": 380,
                  "status": "active",
                  "fallbackMarkdown": "**Sunny** 24C"
                }
              }
            ]
          }
        }
      """.trimIndent()),
    )!!

    assertEquals(1, event.chatPreviews.size)
    assertEquals("prev-9", event.chatPreviews.single().id)
    assertEquals(1, event.mcpAppSurfaces.size)
    assertEquals("mcp:weather-1", event.mcpAppSurfaces.single().surfaceId)
    assertEquals("weather", event.mcpAppSurfaces.single().serverName)
    assertEquals("ui://weather/forecast", event.mcpAppSurfaces.single().resourceUri)

    val streamUpdate = RunStreamEvent.parse(
      topic = "run:run-1",
      event = "ui_surface",
      data = JSONObject("""
        {
          "runId": "run-1",
          "conversationId": "$conversationId",
          "payload": {
            "kind": "mcp_app",
            "surfaceId": "mcp:weather-1",
            "operation": "patch_data",
            "revision": 2,
            "mcpAppState": { "city": "Tokyo", "tempC": 25 }
          }
        }
      """.trimIndent()),
    )!!
    val mergedApp = event.mcpAppSurfaces.single().merge(streamUpdate.mcpAppSurfaces.single())
    assertEquals(2, mergedApp.revision)
    assertEquals("weather", mergedApp.serverName)
    assertEquals("7-Day Forecast", mergedApp.title)
    assertEquals("**Sunny** 24C", mergedApp.fallbackMarkdown)
    assertTrue(mergedApp.mcpAppStateJson!!.contains("Tokyo"))

    val saved = ConversationRepository.parseHistory(
      conversationId,
      """
        {
          "session": {
            "key": "$conversationId",
            "messages": [
              {
                "id": "m-1",
                "role": "assistant",
                "turnId": "run-1",
                "content": "",
                "deliveries": [
                  {
                    "version": 2,
                    "operation": "created",
                    "presentation": {
                      "kind": "inline_preview",
                      "reference": { "kind": "chat_preview", "id": "prev-9", "title": "Unit Converter" },
                      "sourceHash": "$validHashA",
                      "preferredHeight": 480
                    }
                  },
                  {
                    "version": 2,
                    "operation": "created",
                    "presentation": {
                      "kind": "mcp_app",
                      "surfaceId": "mcp:weather-1",
                      "serverName": "weather",
                      "toolName": "forecast_card",
                      "resourceUri": "ui://weather/forecast",
                      "title": "7-Day Forecast",
                      "preferredHeight": 380,
                      "status": "active",
                      "fallbackMarkdown": "**Sunny** 24C"
                    }
                  }
                ]
              }
            ]
          }
        }
      """.trimIndent(),
    ).messages

    assertEquals(1, saved.size)
    assertEquals("prev-9", saved.single().chatPreviews.single().id)
    assertEquals("mcp:weather-1", saved.single().mcpAppSurfaces.single().surfaceId)

    val livePreview = ConversationMessage("preview:prev-9", "assistant", "", turnId = "run-1", chatPreviews = event.chatPreviews)
    val liveApp = ConversationMessage("mcpapp:mcp:weather-1", "assistant", "", turnId = "run-1", mcpAppSurfaces = listOf(mergedApp))
    val presented = chatPresentationMessages(saved, listOf(livePreview, liveApp))
    assertEquals(1, presented.size)
    assertEquals("prev-9", presented.single().chatPreviews.single().id)
    assertEquals(2, presented.single().mcpAppSurfaces.single().revision)
  }

  @Test
  fun mcpAppRejectsNonUiSchemeAndInjectsBridgeShim() {
    val deliveries = JSONArray("""
      [{
        "version": 2,
        "operation": "created",
        "presentation": {
          "kind": "mcp_app",
          "surfaceId": "bad-uri",
          "serverName": "evil",
          "toolName": "open",
          "resourceUri": "https://example.com/app.html",
          "title": "Blocked"
        }
      }]
    """.trimIndent())
    assertTrue(ChatMcpAppSurface.deliveries(deliveries).isEmpty())

    val injected = injectMcpAppBridgeIntoHtml(
      rawHtml = "<html><head><title>App</title></head><body><h1>Hi</h1></body></html>",
      darkTheme = false,
      themeVariables = mapOf(
        "--color-background-primary" to "#FFFFFF",
        "--bad;}</style>" to "#000000",
      ),
    )
    assertTrue(injected.contains("__XOPC_MCP_BRIDGE__"))
    assertTrue(injected.contains("__XOPC_MCP_RECEIVE__"))
    assertTrue(injected.contains("source: window"))
    assertTrue(injected.contains("--color-background-primary:#FFFFFF"))
    assertFalse(injected.contains("--bad"))
    assertEquals("mcp%3Aweather-1", encodeRichUiPathSegment("mcp:weather-1"))
  }

  @Test
  fun a2ui409SurfaceSnapshotParsingAndMonotonicMessageMerge() {
    val locked409 = JSONObject("""
      {
        "ok": false,
        "code": "SURFACE_LOCKED",
        "error": "UI surface \"plan:1\" is submitted and locked against further actions",
        "status": "submitted",
        "surfaceSnapshot": {
          "surfaceId": "plan:1",
          "status": "submitted",
          "closeReason": null,
          "revision": 3,
          "lastSubmission": {
            "actionId": "act-42",
            "actionName": "confirm",
            "sourceComponentId": "btn-1",
            "summaryText": "Confirmed",
            "submittedAtMs": 1735689600000
          }
        }
      }
    """.trimIndent())

    val parsed = ChatA2uiSurface.fromSnapshot(locked409)
    assertNotNull(parsed)
    assertEquals("plan:1", parsed!!.id)
    assertEquals("submitted", parsed.status)
    assertEquals(3, parsed.revision)
    assertEquals("act-42", parsed.lastSubmission?.actionId)
    assertEquals("Confirmed", parsed.lastSubmission?.summaryText)

    // Merging a stale lower-revision snapshot with non-empty messages must NOT overwrite newer messages.
    val newer = ChatA2uiSurface(
      id = "plan:1",
      revision = 3,
      status = "submitted",
      messages = listOf("""{"version":"v0.9","createSurface":{"surfaceId":"plan:1","rev":3}}"""),
    )
    val stale = ChatA2uiSurface(
      id = "plan:1",
      revision = 1,
      status = "active",
      messages = listOf("""{"version":"v0.9","createSurface":{"surfaceId":"plan:1","rev":1}}"""),
    )
    val merged = newer.merge(stale)
    assertEquals(3, merged.revision)
    assertEquals("submitted", merged.status)
    assertEquals(newer.messages, merged.messages)

    // Path traversal IDs must be rejected and non-string fields must not be stringified.
    assertFalse(ChatA2uiSurface.isValidId("."))
    assertFalse(ChatA2uiSurface.isValidId(".."))
    val nonStringObj = JSONObject("""{"error":{"code":"BAD","message":"nested"},"count":5,"flag":true}""")
    assertNull(nonStringObj.optNonNullString("error"))
    assertNull(nonStringObj.optNonNullString("count"))
    assertNull(nonStringObj.optNonNullString("flag"))
  }

  @Test
  fun mcpAppStrictPayloadsAnd403ApprovalHandlingMatchGatewayContract() {
    // 1. tools/call body must contain strictly `name` and `arguments` with zero extra keys.
    val toolBody = JSONObject(buildMcpAppToolCallBody(" create_issue ", JSONObject().put("title", "Bug")))
    assertEquals(setOf("name", "arguments"), toolBody.keys().asSequence().toSet())
    assertEquals("create_issue", toolBody.getString("name"))
    assertEquals("Bug", toolBody.getJSONObject("arguments").getString("title"))
    assertFalse(toolBody.has("approved"))

    // 2. context body must omit `widgetState` when null and cap text at 4000 chars.
    val longText = "x".repeat(5_000)
    val ctxNoState = JSONObject(buildMcpAppContextBody("update_model_context", longText, null))
    assertEquals(setOf("kind", "summaryText"), ctxNoState.keys().asSequence().toSet())
    assertEquals("update_model_context", ctxNoState.getString("kind"))
    assertEquals(4_000, ctxNoState.getString("summaryText").length)
    assertFalse(ctxNoState.has("widgetState"))

    val followUpWithState = JSONObject(
      buildMcpAppContextBody("follow_up_message", "Continue", JSONObject().put("step", 2)),
    )
    assertEquals(setOf("kind", "text", "widgetState"), followUpWithState.keys().asSequence().toSet())
    assertEquals("follow_up_message", followUpWithState.getString("kind"))
    assertEquals("Continue", followUpWithState.getString("text"))
    assertEquals(2, followUpWithState.getJSONObject("widgetState").getInt("step"))

    // 3. 403 APPROVAL_REQUIRED parsing and JSON-RPC -32001 response.
    val raw403 = """
      {
        "ok": false,
        "code": "APPROVAL_REQUIRED",
        "error": "Tool \"delete_item\" on MCP server \"linear\" requires explicit approval",
        "effect": { "kind": "open_permission_review" },
        "serverName": "linear",
        "toolName": "delete_item",
        "destructiveHint": true
      }
    """.trimIndent()
    val notice = parseMcpAppApprovalError(
      status = 403,
      code = null,
      detail = null,
      body = raw403,
      fallbackToolName = "fallback",
      fallbackServerName = "fallback-server",
    )
    assertNotNull(notice)
    assertEquals("delete_item", notice!!.toolName)
    assertEquals("linear", notice.serverName)
    assertTrue(notice.destructive)
    assertTrue(notice.reason.contains("requires explicit approval"))

    assertNull(parseMcpAppApprovalError(500, "APPROVAL_REQUIRED", null, raw403, "t", "s"))
    assertNull(parseMcpAppApprovalError(403, "CROSS_SERVER_TOOL_DENIED", null, """{"ok":false,"code":"CROSS_SERVER_TOOL_DENIED"}""", "t", "s"))

    val rpcErr = buildMcpAppApprovalJsonRpcError("req-7", notice.reason)
    assertEquals("2.0", rpcErr.getString("jsonrpc"))
    assertEquals("req-7", rpcErr.getString("id"))
    assertEquals(MCP_APP_ERR_APPROVAL_REQUIRED, rpcErr.getJSONObject("error").getInt("code"))
    assertEquals("APPROVAL_REQUIRED", rpcErr.getJSONObject("error").getJSONObject("data").getString("code"))
  }

  @Test
  fun mcpAppJsonRpcIdValidationAndHttpsLinkAndMergeMetadataPreservation() {
    val stringId = parseMcpAppJsonRpcId(JSONObject("""{"jsonrpc":"2.0","id":"abc","method":"ui/initialize"}"""))
    assertTrue(stringId.valid)
    assertEquals("abc", stringId.value)

    val intId = parseMcpAppJsonRpcId(JSONObject("""{"jsonrpc":"2.0","id":42,"method":"ui/initialize"}"""))
    assertTrue(intId.valid)
    assertEquals(42, intId.value)

    val notification = parseMcpAppJsonRpcId(JSONObject("""{"jsonrpc":"2.0","method":"ui/notifications/initialized"}"""))
    assertTrue(notification.valid)
    assertNull(notification.value)

    val boolId = parseMcpAppJsonRpcId(JSONObject("""{"jsonrpc":"2.0","id":true,"method":"ui/initialize"}"""))
    assertFalse(boolId.valid)

    val objId = parseMcpAppJsonRpcId(JSONObject("""{"jsonrpc":"2.0","id":{},"method":"ui/initialize"}"""))
    assertFalse(objId.valid)

    assertTrue(isSafeHttpsExternalUrl("https://example.com/docs?q=1"))
    assertFalse(isSafeHttpsExternalUrl("http://example.com"))
    assertFalse(isSafeHttpsExternalUrl("javascript:alert(1)"))
    assertFalse(isSafeHttpsExternalUrl("https://"))
    assertFalse(isSafeHttpsExternalUrl("https:opaque"))

    // Partial stream update must preserve initial preferredDisplayMode, preferredHeight, and closed status.
    val initial = ChatMcpAppSurface(
      surfaceId = "mcp:board-1",
      serverName = "linear",
      toolName = "board",
      resourceUri = "ui://linear/board",
      title = "Sprint Board",
      preferredDisplayMode = "modal",
      preferredHeight = 620,
      status = "active",
      revision = 1,
    )
    val patch = ChatMcpAppSurface.stream(JSONObject("""
      {
        "kind": "mcp_app",
        "surfaceId": "mcp:board-1",
        "operation": "patch_data",
        "revision": 2,
        "mcpAppState": { "count": 3 }
      }
    """.trimIndent()))!!
    val merged = initial.merge(patch)
    assertEquals("modal", merged.preferredDisplayMode)
    assertEquals(620, merged.preferredHeight)
    assertEquals("active", merged.status)
    assertEquals(2, merged.revision)

    val closedSnap = ChatMcpAppSurface.fromSnapshot(JSONObject("""
      {"surfaceId":"mcp:board-1","status":"closed","revision":3}
    """.trimIndent()))!!
    val closed = merged.merge(closedSnap)
    assertEquals("closed", closed.status)
    assertEquals("modal", closed.preferredDisplayMode)
    assertEquals(620, closed.preferredHeight)
  }

  @Test
  fun sandboxedWebViewUrlFilterCssSanitizationChipDeduplicationAndLivePreviewHashRetention() {
    assertTrue(isAllowedSandboxedWebViewUrl("about:blank"))
    assertTrue(isAllowedSandboxedWebViewUrl("about:srcdoc"))
    assertTrue(isAllowedSandboxedWebViewUrl("data:image/png;base64,AAAA"))
    assertTrue(isAllowedSandboxedWebViewUrl("blob:null/123"))
    assertFalse(isAllowedSandboxedWebViewUrl("https://evil.example/steal.js"))
    assertFalse(isAllowedSandboxedWebViewUrl("http://127.0.0.1:8080/api"))
    assertFalse(isAllowedSandboxedWebViewUrl("file:///etc/passwd"))
    assertFalse(isAllowedSandboxedWebViewUrl("content://media/external/images/1"))
    assertFalse(isAllowedSandboxedWebViewUrl("about:config"))
    assertFalse(isAllowedSandboxedWebViewUrl(null))

    val previewHtml = buildChatPreviewHtml(
      revision = ChatPreviewRevision(
        previewId = "p1",
        sourceHash = validHashA,
        markup = "<div>ok</div>",
      ),
      darkTheme = false,
      themeVariables = mapOf(
        "--color-surface-panel" to "#FFFFFF;}</style><script>evil()</script>",
        "--color-fg" to "#111827",
      ),
    )
    assertFalse(previewHtml.contains("</style><script>"))
    assertFalse(previewHtml.contains("<script>evil()"))
    assertFalse(previewHtml.contains(";}"))

    val targets = listOf(
      ConversationTarget("chat_preview", "prev-1", "Calculator"),
      ConversationTarget("mcp_app", "mcp:1", "Weather"),
      ConversationTarget("a2ui_surface", "card:1", "Confirm"),
      ConversationTarget("note", "note-9", "Release Notes"),
      ConversationTarget("chat_preview", "prev-other", "Unrelated Preview"),
    )
    val filtered = filterVisibleMessageTargets(
      targets = targets,
      a2uiSurfaces = listOf(ChatA2uiSurface(id = "card:1")),
      chatPreviews = listOf(ChatPreviewSurface(id = "prev-1", title = "Calculator", sourceHash = validHashA)),
      mcpAppSurfaces = listOf(ChatMcpAppSurface(surfaceId = "mcp:1")),
    )
    assertEquals(listOf("note-9", "prev-other"), filtered.map { it.id })

    // Live chat preview with a newer sourceHash must be retained even if an older hash for the same ID is saved.
    val savedOld = ConversationMessage(
      id = "m-1",
      role = "assistant",
      text = "",
      turnId = "run-1",
      chatPreviews = listOf(ChatPreviewSurface(id = "prev-1", title = "Calc", sourceHash = validHashA)),
    )
    val liveNew = ConversationMessage(
      id = "preview:prev-1",
      role = "assistant",
      text = "",
      turnId = "run-2",
      chatPreviews = listOf(ChatPreviewSurface(id = "prev-1", title = "Calc v2", sourceHash = validHashB)),
    )
    val retained = retainUnsavedLiveMessages(listOf(liveNew), listOf(savedOld), activeRunId = "run-2")
    assertEquals(1, retained.size)
    assertEquals(validHashB, retained.single().chatPreviews.single().sourceHash)

    val savedNew = savedOld.copy(chatPreviews = listOf(ChatPreviewSurface(id = "prev-1", title = "Calc v2", sourceHash = validHashB)))
    assertTrue(retainUnsavedLiveMessages(listOf(liveNew), listOf(savedNew), activeRunId = null).isEmpty())
  }

  @Test
  fun richUiStringsContainZeroTechnicalJargon() {
    val candidates = listOf(File("src/main"), File("app/src/main"))
    val mainDir = candidates.first { it.resolve("res/values/strings.xml").isFile }
    val jargon = listOf("A2UI", "MCP", "JSON-RPC", "WebView", "fallbackMarkdown")
    val richPrefix = Regex("""<string name="chat_(?:a2ui|preview|mcp_app)_[^"]*">([^<]*)</string>""")
    for (relPath in listOf("res/values/strings.xml", "res/values-zh-rCN/strings.xml")) {
      val content = mainDir.resolve(relPath).readText()
      val matches = richPrefix.findAll(content).toList()
      assertTrue("Expected Rich UI strings in $relPath", matches.size >= 20)
      for (m in matches) {
        val value = m.groupValues[1]
        for (term in jargon) {
          assertFalse("Technical jargon '$term' found in $relPath: ${m.value}", value.contains(term, ignoreCase = true))
        }
      }
    }
    val mcpPanel = mainDir.resolve("java/ai/xopc/mobile/ui/main/ChatMcpAppPanel.kt").readText()
    assertFalse("ChatMcpAppPanel must not hardcode 'MCP · ' badge prefix", mcpPanel.contains("MCP ·"))
  }
}
