package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AssistantDelivery
import ai.xopc.mobile.gateway.AssistantDeliveryPage
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.AssistantWork
import ai.xopc.mobile.gateway.AssistantWorkPage
import ai.xopc.mobile.gateway.AutonomyPromotion
import ai.xopc.mobile.gateway.ProactiveFocusRule
import ai.xopc.mobile.gateway.ProactiveFollowingSnapshot
import ai.xopc.mobile.gateway.ProactiveMatter
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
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

  @Test fun avatarFollowsScrollingAndThreeTabsSwitchBetweenTasksFollowingAndLibrary() {
    val work = List(20) { index ->
      AssistantWork("task-$index", "Task $index", if (index == 0) "waiting_user" else "running", if (index == 0) "waiting_user" else "running", index == 0, 123L)
    }
    val file = AssistantDelivery("delivery", "Weekly report", "Reporting", "source", null, null, null)
    val tab = mutableStateOf(AssistantOverviewTab.Tasks)
    val deliveries = mutableStateOf(AssistantOverviewList<AssistantDeliveryPage>())
    val following = ProactiveFollowingSnapshot(
      matters = listOf(
        ProactiveMatter("matter-1", "Track vendor reply", "Watch inbox", "On reply", "waiting_user", null, null, "Waiting on quote", 2),
      ),
      activeCount = 1,
    )
    val promotions = listOf(
      AutonomyPromotion("promo-1", "Auto-prepare digest", "Prepare local draft", "Local drafts only", 3, "pending"),
    )
    val rules = listOf(
      ProactiveFocusRule("rule-1", "Release alerts", "Watch release blockers", "watch", true, 1),
    )
    var opened = ""
    var editOpened = false
    var prefilled = ""
    var acceptedPromo = ""
    compose.setContent {
      MaterialTheme {
        AssistantOverviewContent(
          agent = AssistantRecord("ada", "assistant", "ready", "Ada", "loopi", null),
          avatar = null,
          clarification = null,
          tab = tab.value,
          onTab = { tab.value = it },
          work = AssistantOverviewList(AssistantWorkPage(work, emptyList(), 0), loading = false),
          following = AssistantOverviewList(following, loading = false),
          promotions = AssistantOverviewList(promotions, loading = false),
          schedules = AssistantOverviewList(emptyList(), loading = false),
          focusRules = AssistantOverviewList(rules, loading = false),
          deliveries = deliveries.value,
          onEdit = { editOpened = true },
          onPrefillChat = { prefilled = it },
          onDelivery = { opened = it.id },
          onAcceptPromotion = { acceptedPromo = it.id },
          modifier = Modifier,
        )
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
    compose.onNodeWithTag("assistant-overview-following-tab").assertIsSelected()
    compose.onNodeWithTag("assistant-overview-add-followup").assertExists()
    compose.onNodeWithTag("assistant-overview-add-schedule").performClick()
    assertTrue(prefilled.isNotBlank())
    compose.onNodeWithTag("assistant-overview-promotion-accept-promo-1").performClick()
    assertEquals("promo-1", acceptedPromo)
    compose.onNodeWithTag("assistant-overview-matter-matter-1").assertExists()
    compose.onNodeWithTag("assistant-overview-focus-rule-1").assertExists()

    compose.onNodeWithTag("assistant-overview-following-list").performTouchInput { swipeLeft() }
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
