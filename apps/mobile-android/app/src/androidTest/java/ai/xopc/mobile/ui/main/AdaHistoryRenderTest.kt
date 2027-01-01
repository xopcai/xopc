package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.theme.XopcTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.junit.Rule
import org.junit.Test

class AdaHistoryRenderTest {
  @get:Rule val compose = createComposeRule()

  @Test fun scrollingBackToFormRebindsCheckboxAfterSnapshotRefresh() {
    val packets = ChatA2uiSurface.packets(JSONArray("""
      [
        {"version":"v0.9","createSurface":{"surfaceId":"ada-form","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}},
        {"version":"v0.9","updateComponents":{"surfaceId":"ada-form","components":[
          {"id":"root","component":"Column","children":["intro","c1","c2","c3"]},
          {"id":"intro","component":"Text","text":"Overview"},
          {"id":"c1","component":"Card","child":"form"},
          {"id":"form","component":"Column","children":["h1","feedback","diagnostics","submit"]},
          {"id":"h1","component":"Text","text":"Feedback","variant":"h4"},
          {"id":"feedback","component":"TextField","label":"Comment","value":{"path":"/feedback"}},
          {"id":"diagnostics","component":"CheckBox","label":"Include details","value":{"path":"/diagnostics"}},
          {"id":"submit","component":"Button","child":"submitText","action":{"event":{"name":"submit","context":{"feedback":{"path":"/feedback"},"diagnostics":{"path":"/diagnostics"}}}}},
          {"id":"submitText","component":"Text","text":"Send"},
          {"id":"c2","component":"Card","child":"comparison"},
          {"id":"comparison","component":"Column","children":["h2","a","b","pickA","pickB"]},
          {"id":"h2","component":"Text","text":"Options","variant":"h4"},
          {"id":"a","component":"Text","text":"First"},
          {"id":"b","component":"Text","text":"Second"},
          {"id":"pickA","component":"Button","child":"txtA","action":{"event":{"name":"selectA"}}},
          {"id":"txtA","component":"Text","text":"Choose first"},
          {"id":"pickB","component":"Button","child":"txtB","action":{"event":{"name":"selectB"}}},
          {"id":"txtB","component":"Text","text":"Choose second"},
          {"id":"c3","component":"Card","child":"board"},
          {"id":"board","component":"Column","children":["h3","done","running","waiting","step"]},
          {"id":"h3","component":"Text","text":"Progress","variant":"h4"},
          {"id":"done","component":"Text","text":"Complete"},
          {"id":"running","component":"Text","text":{"path":"/androidStatus"}},
          {"id":"waiting","component":"Text","text":{"path":"/harmonyStatus"}},
          {"id":"step","component":"Button","child":"stepText","action":{"event":{"name":"advance","context":{"androidStatus":{"path":"/androidStatus"},"harmonyStatus":{"path":"/harmonyStatus"}}}}},
          {"id":"stepText","component":"Text","text":"Next"}
        ]}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/","value":{"feedback":"","diagnostics":false,"androidStatus":"Pending","harmonyStatus":"Queued"}}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/feedback","value":""}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/diagnostics","value":true}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/androidStatus","value":"Running"}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/harmonyStatus","value":"Waiting"}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/androidStatus","value":"Snapshot loaded"}},
        {"version":"v0.9","updateDataModel":{"surfaceId":"ada-form","path":"/harmonyStatus","value":"Ready"}}
      ]
    """))
    val surface = ChatA2uiSurface("ada-form", fallback = "Offline", messages = packets.take(3), status = "active")
    val state = ConnectionUiState(
      profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), ""),
      selectedConversationId = "11111111-2222-3333-4444-555555555555",
      messages = List(35) { index ->
        ConversationMessage("message-$index", "assistant", "Reply $index",
          a2uiSurfaces = if (index == 0) listOf(surface) else emptyList())
      },
    )
    compose.setContent {
      XopcTheme {
        CompositionLocalProvider(LocalChatA2uiRequest provides { _, _, _ ->
          delay(180)
          """{"surface":{"surfaceId":"ada-form","revision":7,"status":"active","messagesV09":$packets}}"""
        }) {
          MainContent(selectedTab = HomeTab.Assistant, connection = state)
        }
      }
    }

    val list = compose.onNodeWithTag("assistant-message-list")
    repeat(4) {
      // Start with a gesture to disengage auto-follow before jumping to older history.
      list.performTouchInput { swipeDown(durationMillis = 500) }
      compose.waitForIdle()
      list.performScrollToIndex(0)
      compose.waitUntil(5_000) {
        compose.onAllNodesWithText("Snapshot loaded").fetchSemanticsNodes().isNotEmpty() &&
          compose.onAllNodesWithText("Include details").fetchSemanticsNodes().isNotEmpty()
      }
      list.performScrollToIndex(18)
      compose.waitForIdle()
    }
  }
}
