package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatA2uiSurface
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test

class ChatA2uiPanelScrollTest {
  @get:Rule val compose = createComposeRule()

  private fun listSurface(): ChatA2uiSurface {
    val create = """{"version":"v0.9","createSurface":{"surfaceId":"ada-list-card","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}"""
    val components = """
      {
        "version": "v0.9",
        "updateComponents": {
          "surfaceId": "ada-list-card",
          "components": [
            {
              "id": "root",
              "component": "Column",
              "justify": "stretch",
              "align": "stretch",
              "children": ["heading", "vlist", "row-weights", "hlist"]
            },
            { "id": "heading", "component": "Text", "text": "Release Checklist", "weight": 0 },
            {
              "id": "vlist",
              "component": "List",
              "direction": "vertical",
              "align": "stretch",
              "children": ["item-1", "item-2", "item-1"]
            },
            { "id": "item-1", "component": "Text", "text": "Vertical Item One" },
            { "id": "item-2", "component": "Text", "text": "Vertical Item Two" },
            {
              "id": "row-weights",
              "component": "Row",
              "children": ["row-zero", "row-pos"]
            },
            { "id": "row-zero", "component": "Text", "text": "Zero Weight", "weight": 0 },
            { "id": "row-pos", "component": "Text", "text": "Positive Weight", "weight": 1 },
            {
              "id": "hlist",
              "component": "List",
              "direction": "horizontal",
              "children": ["chip-1", "chip-1"]
            },
            { "id": "chip-1", "component": "Text", "text": "Horizontal Item" }
          ]
        }
      }
    """.trimIndent()
    return ChatA2uiSurface(
      id = "ada-list-card",
      title = "Checklist",
      fallback = "Fallback checklist",
      messages = listOf(create, components),
      status = "active",
    )
  }

  @Test
  fun scrollingUpIntoA2uiVerticalListCardDoesNotCrashAndExpandsInSheet() {
    val surface = listSurface()
    compose.setContent {
      MaterialTheme {
        CompositionLocalProvider(LocalChatA2uiRequest provides { _, _, _ -> error("offline") }) {
          val listState = rememberLazyListState(initialFirstVisibleItemIndex = 12)
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().testTag("test-ada-timeline"),
          ) {
            item(key = "a2ui-history-row") {
              ChatA2uiPanel(surface)
            }
            items(15, key = { "spacer-$it" }) { idx ->
              Box(modifier = Modifier.fillMaxWidth().height(120.dp)) {
                Text("Later message $idx")
              }
            }
          }
        }
      }
    }

    // Scroll up from the bottom of the timeline to bring the historical A2UI card into view.
    compose.onNodeWithTag("test-ada-timeline").performScrollToIndex(0)
    compose.waitUntil(5_000) {
      compose.onAllNodesWithText("Vertical Item Two").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithText("Release Checklist").assertIsDisplayed()
    compose.onNodeWithText("Vertical Item Two").assertIsDisplayed()
    compose.onNodeWithText("Positive Weight").assertIsDisplayed()

    // Expanding into the verticalScroll bottom sheet must also render vertical A2UI Lists safely.
    val expandLabel = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.chat_a2ui_expand)
    compose.onNodeWithText(expandLabel).performClick()
    compose.waitUntil(5_000) {
      compose.onAllNodesWithText("Vertical Item Two").fetchSemanticsNodes().size >= 2
    }
    compose.onNodeWithTag("chat-a2ui-sheet-close-ada-list-card").performClick()
  }
}
