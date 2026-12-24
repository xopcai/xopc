package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.XopcTheme
import androidx.activity.ComponentActivity
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalFoundationApi::class)
class SwipeToReplyGestureTest {
  @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

  @Test fun leftwardSwipeStartingInsideCombinedClickableAssistantBubbleTriggersReply() {
    var replyCount = 0
    var clickCount = 0
    var longClickCount = 0

    rule.setContent {
      XopcTheme {
        SwipeToReplyRow(
          messageId = "assistant-1",
          enabled = true,
          onReply = { replyCount++ },
        ) {
          Box(
            modifier = Modifier
              .fillMaxWidth(0.92f)
              .height(96.dp)
              .combinedClickable(
                onClick = { clickCount++ },
                onLongClick = { longClickCount++ },
              )
              .testTag("assistant-bubble"),
          ) {
            Text("Assistant reply body")
          }
        }
      }
    }

    val bubble = rule.onNodeWithTag("assistant-bubble")
    // Dragging left inside the combinedClickable bubble must fire onReply without firing click/longClick.
    bubble.performTouchInput {
      swipe(
        start = Offset(width * 0.7f, centerY),
        end = Offset(width * 0.1f, centerY),
        durationMillis = 250,
      )
    }
    rule.waitForIdle()
    assertEquals(1, replyCount)
    assertEquals(0, clickCount)
    assertEquals(0, longClickCount)

    // Regular tap and long press still work cleanly.
    bubble.performTouchInput { click() }
    rule.waitForIdle()
    assertEquals(1, clickCount)

    bubble.performTouchInput { longClick() }
    rule.waitForIdle()
    assertEquals(1, longClickCount)
    assertEquals(1, replyCount)
  }

  @Test fun horizontalScrollChildRetainsPriorityOverSwipeToReply() {
    var replyCount = 0
    var scrolledValue = 0

    rule.setContent {
      XopcTheme {
        val codeScroll = rememberScrollState()
        scrolledValue = codeScroll.value
        SwipeToReplyRow(
          messageId = "assistant-code",
          enabled = true,
          onReply = { replyCount++ },
        ) {
          Box(
            modifier = Modifier
              .fillMaxWidth(0.92f)
              .height(80.dp)
              .combinedClickable(onClick = {}, onLongClick = {})
              .horizontalScroll(codeScroll)
              .testTag("assistant-code-block"),
          ) {
            Box(modifier = Modifier.width(1200.dp).height(80.dp)) {
              Text("very long code line")
            }
          }
        }
      }
    }

    rule.onNodeWithTag("assistant-code-block").performTouchInput {
      swipe(
        start = Offset(width * 0.7f, centerY),
        end = Offset(width * 0.1f, centerY),
        durationMillis = 250,
      )
    }
    rule.waitForIdle()
    assertEquals(0, replyCount)
    assertTrue("Expected nested horizontal scroll to move", scrolledValue > 0)
  }
}
