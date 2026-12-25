package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.theme.XopcTheme
import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import kotlinx.coroutines.awaitCancellation
import org.junit.Rule
import org.junit.Test

class SidebarGestureTest {
  @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

  @Test fun openingDraftKeepsSidebarAvailableAndReservesSystemEdge() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    rule.setContent {
      XopcTheme {
        MainContent(connection = ConnectionUiState(profile = profile), onCreateOrdinaryDraft = { awaitCancellation() })
      }
    }
    val root = rule.onRoot()
    val drawer = rule.onNodeWithTag("chat-sidebar")
    root.performTouchInput { swipe(Offset(2f, center.y), Offset(width * 0.8f, center.y), 300) }
    drawer.assertDoesNotExist()
    root.performTouchInput { swipe(Offset(width * 0.2f, center.y), Offset(width * 0.8f, center.y), 350) }
    drawer.assertIsDisplayed()
  }

  @Test fun shortSwipeSettlesBeforeReopeningAndClosing() {
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    rule.setContent {
      XopcTheme {
        MainContent(
          connection = ConnectionUiState(profile = profile, selectedConversationId = "conversation",
            realtimeStatus = "connected", draftModelReady = true),
          onCreateOrdinaryDraft = { "conversation" },
        )
      }
    }
    val content = rule.onNodeWithTag("assistant-content-area")
    val drawer = rule.onNodeWithTag("chat-sidebar")
    content.performTouchInput { swipe(Offset(width * 0.2f, center.y), Offset(width * 0.3f, center.y), 450) }
    drawer.assertDoesNotExist()
    content.performTouchInput { swipe(Offset(width * 0.2f, center.y), Offset(width * 0.8f, center.y), 350) }
    drawer.assertIsDisplayed()
    rule.onRoot().performTouchInput { swipe(Offset(width * 0.7f, center.y), Offset(width * 0.1f, center.y), 390) }
    drawer.assertDoesNotExist()
    rule.onNodeWithTag("chat-header-sidebar").performTouchInput { click() }
    drawer.assertIsDisplayed()
    rule.onRoot().performTouchInput { click(Offset(width * 0.95f, center.y)) }
    drawer.assertDoesNotExist()
  }
}
