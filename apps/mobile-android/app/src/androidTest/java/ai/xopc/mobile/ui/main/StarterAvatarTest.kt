package ai.xopc.mobile.ui.main

import android.animation.ValueAnimator
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class StarterAvatarTest {
  @get:Rule val composeTestRule = createAndroidComposeRule<ComponentActivity>()

  @Test fun starterAvatarChangesWorkFramesAndHoldsItsWaitingPose() = verifyAvatar("coder", "")
  @Test fun codexUsesRuntimeReference() = verifyAvatar("my-agent", "xopc:runtime:codex")
  @Test fun antigravityUsesRuntimeReference() = verifyAvatar("my-agent", "xopc:runtime:agy")
  @Test fun claudeUsesRuntimeReference() = verifyAvatar("my-agent", "xopc:runtime:claude")

  private fun verifyAvatar(id: String, reference: String) {
    val waiting = mutableStateOf(false)
    val isActive = mutableStateOf(true)
    composeTestRule.mainClock.autoAdvance = false
    composeTestRule.setContent {
      AgentAvatar(null, reference, id, 64.dp, active = isActive.value, modifier = Modifier.testTag("starter-avatar"),
        working = true, waiting = waiting.value)
    }
    val avatar = composeTestRule.onNodeWithTag("starter-avatar")
    fun capture() = avatar.captureToImage().asAndroidBitmap()
    composeTestRule.mainClock.advanceTimeBy(32)
    val work = capture()
    composeTestRule.mainClock.advanceTimeBy(510)
    assertEquals(!ValueAnimator.areAnimatorsEnabled(), work.sameAs(capture()))
    waiting.value = true
    composeTestRule.mainClock.advanceTimeBy(40)
    val attentive = capture()
    composeTestRule.mainClock.advanceTimeBy(550)
    assertTrue(attentive.sameAs(capture()))
    isActive.value = false
    composeTestRule.mainClock.advanceTimeBy(40)
    val still = capture()
    composeTestRule.mainClock.advanceTimeBy(4000)
    assertTrue(still.sameAs(capture()))
  }
}
