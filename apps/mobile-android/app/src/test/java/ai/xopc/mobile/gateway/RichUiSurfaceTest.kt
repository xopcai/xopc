package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.buildChatPreviewHtml
import ai.xopc.mobile.ui.main.chatPresentationMessages
import ai.xopc.mobile.ui.main.encodeRichUiPathSegment
import ai.xopc.mobile.ui.main.formatReceiptClock
import ai.xopc.mobile.ui.main.injectMcpAppBridgeIntoHtml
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
      themeVariables = mapOf("--color-background-primary" to "#FFFFFF"),
    )
    assertTrue(injected.contains("__XOPC_MCP_BRIDGE__"))
    assertTrue(injected.contains("__XOPC_MCP_RECEIVE__"))
    assertTrue(injected.contains("--color-background-primary:#FFFFFF"))
    assertEquals("mcp%3Aweather-1", encodeRichUiPathSegment("mcp:weather-1"))
  }
}
