package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class BottomTabEditorSheetTest {
  @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

  @Test fun editorStaysAtTheBottomAtBothDrawerHeights() {
    val spaces = mutableStateOf(emptyList<SpaceSummary>())
    val open = mutableStateOf(true)
    val request = BottomTabEditorRequest()
    rule.setContent {
      Box(Modifier.fillMaxSize().testTag("editor-host"))
      if (open.value) BottomTabEditorSheet(
        spaces = spaces.value,
        layout = SpacesLayout.Empty,
        assistantName = null,
        assistantAvatar = null,
        assistantAppearance = "loopi",
        request = request,
        onDismiss = { open.value = false },
        onApplyLayout = {},
      )
    }

    val host = rule.onNodeWithTag("editor-host").fetchSemanticsNode().boundsInWindow
    val drawer = rule.onNodeWithTag("bottom-tab-editor-sheet")
    val tolerance = with(rule.density) { 2.dp.toPx() }
    fun assertDrawerHeight(fraction: Float) {
      val bounds = drawer.assertIsDisplayed().fetchSemanticsNode().boundsInWindow
      assertEquals("Drawer bottom", host.bottom, bounds.bottom, tolerance)
      assertEquals("Drawer height", host.height * fraction, bounds.height, tolerance)
    }

    assertDrawerHeight(0.46f)
    rule.runOnIdle { spaces.value = listOf(installedSpace("one"), installedSpace("two")) }
    assertDrawerHeight(0.56f)
    rule.runOnIdle { spaces.value = (1..8).map { installedSpace("App $it") } }
    rule.onNodeWithText("App 8").performScrollTo().assertIsDisplayed()
    assertDrawerHeight(0.56f)
    rule.onNodeWithTag("bottom-tab-editor-done").assertIsDisplayed().performClick()
    drawer.assertDoesNotExist()
  }

  private fun installedSpace(id: String) = SpaceSummary(
    id = id,
    extensionId = id,
    projectId = "project",
    name = id,
    description = null,
    idea = "",
    status = "installed",
    draftVersion = 1,
    activeVersion = 1,
    activeReleaseId = null,
    installationState = "installed",
    enabled = true,
    updatedAt = 0L,
  )
}
