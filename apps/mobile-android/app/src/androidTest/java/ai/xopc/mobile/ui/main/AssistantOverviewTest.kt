package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.AssistantDelivery
import ai.xopc.mobile.gateway.AssistantDeliveryPage
import ai.xopc.mobile.gateway.AssistantWork
import ai.xopc.mobile.gateway.AssistantWorkPage
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AssistantOverviewTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test fun avatarFollowsScrollingAndLibraryOpensTheAssociatedDelivery() {
    val work = List(20) { index ->
      AssistantWork("task-$index", "Task $index", "active", "running", "running", index == 0, 123L)
    }
    val file = AssistantDelivery("delivery", "Weekly report", "Reporting", "source", null, null, null)
    val library = mutableStateOf(false)
    val deliveries = mutableStateOf(AssistantOverviewList<AssistantDeliveryPage>())
    var opened = ""
    var editOpened = false
    compose.setContent {
      MaterialTheme {
        AssistantOverviewContent(AssistantRecord("ada", "assistant", "ready", "Ada", "loopi", null),
          null, null, library.value, { library.value = it },
          AssistantOverviewList(AssistantWorkPage(work, emptyList(), 0), loading = false),
          AssistantOverviewList(emptyList(), loading = false),
          deliveries.value,
          {}, { editOpened = true }, {}, {}, {}, { opened = it.id }, {}, {}, {}, Modifier)
      }
    }
    val portrait = compose.onNodeWithTag("assistant-overview-avatar")
    val name = compose.onNodeWithText("Ada")
    fun assertAvatarAboveName() {
      val avatarBounds = portrait.getUnclippedBoundsInRoot()
      val nameBounds = name.getUnclippedBoundsInRoot()
      val avatarCenter = (avatarBounds.left.value + avatarBounds.right.value) / 2
      val nameCenter = (nameBounds.left.value + nameBounds.right.value) / 2
      assertEquals(nameCenter, avatarCenter, 1f)
      assertTrue(avatarBounds.bottom <= nameBounds.top)
    }
    portrait.assertWidthIsEqualTo(116.dp)
    assertAvatarAboveName()
    val tasks = compose.onNodeWithTag("assistant-overview-task-list")
    tasks.performTouchInput { swipeUp() }
    portrait.assertWidthIsEqualTo(68.dp)
    assertAvatarAboveName()
    portrait.performTouchInput { click() }
    compose.runOnIdle { assertTrue(editOpened) }
    tasks.performTouchInput { swipeDown() }
    portrait.assertWidthIsEqualTo(116.dp)
    assertAvatarAboveName()
    val indicator = compose.onNodeWithTag("segmented-tab-indicator")
    val taskEdge = indicator.getUnclippedBoundsInRoot().left
    tasks.performTouchInput {
      down(center)
      moveBy(Offset(-width * 0.22f, 0f))
    }
    assertTrue(indicator.getUnclippedBoundsInRoot().left > taskEdge)
    tasks.performTouchInput { cancel() }
    compose.onNodeWithTag("assistant-overview-tasks-tab").assertIsSelected()
    tasks.performTouchInput { swipeLeft() }
    compose.onNodeWithTag("assistant-overview-library-tab").assertIsSelected()
    val skeleton = compose.onNodeWithTag("assistant-overview-library-loading")
    skeleton.assertExists()
    val item = compose.onNodeWithTag("assistant-overview-delivery-delivery")
    item.assertDoesNotExist()
    compose.runOnIdle { deliveries.value = AssistantOverviewList(AssistantDeliveryPage(listOf(file), 15)) }
    skeleton.assertDoesNotExist()
    compose.onNodeWithTag("assistant-overview-library-loading-more").assertExists()
    item.performClick()
    assertEquals("delivery", opened)
  }
}
