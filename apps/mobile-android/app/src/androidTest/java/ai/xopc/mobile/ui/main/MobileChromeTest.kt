package ai.xopc.mobile.ui.main

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class MobileChromeTest {
  // Modal sheets and their hosts have separate window origins.
  private fun androidx.compose.ui.semantics.SemanticsNode.screenBounds() =
    layoutInfo.coordinates.run { boundsInWindow().translate(positionOnScreen() - positionInWindow()) }

  @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

  @Test fun pageTitleStaysBetweenTheBackAndActionsInANarrowHeader() {
    rule.setContent {
      val density = LocalDensity.current
      CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale = 2f)) {
        Box(Modifier.width(300.dp)) {
          XopcPageHeader(backTag = "back", onBack = {}, titleContent = {
            PageTitleMenu(listOf(SegmentOption("tasks", "All scheduled tasks", "tasks")), "tasks", "title") {}
          }) {
            IconButton(onClick = {}, modifier = Modifier.size(48.dp).testTag("search")) {}
            IconButton(onClick = {}, modifier = Modifier.size(48.dp).testTag("add")) {}
          }
        }
      }
    }

    val title = rule.onNodeWithTag("title").getUnclippedBoundsInRoot()
    val back = rule.onNodeWithTag("back").getUnclippedBoundsInRoot()
    val search = rule.onNodeWithTag("search").getUnclippedBoundsInRoot()
    assertTrue(title.right > title.left)
    assertTrue(title.left > back.right)
    assertTrue(title.right < search.left)
  }

  @OptIn(ExperimentalMaterial3Api::class)
  @Test fun sheetPresetsLimitHeightAndCompactContentCanScroll() {
    val preset = mutableStateOf(XopcSheetPreset.Immersive)
    rule.setContent {
      Box(Modifier.fillMaxSize().testTag("sheet-host"))
      XopcBottomSheet(preset.value, onDismissRequest = {}, modifier = Modifier.testTag("sheet")) {
        Spacer(Modifier.height(1200.dp))
        Text("Last action")
      }
    }

    val host = rule.onNodeWithTag("sheet-host").fetchSemanticsNode().screenBounds()
    val sheet = rule.onNodeWithTag("sheet")
    val tolerancePx = with(rule.density) { 2.dp.toPx() }
    fun sheetHeight(): Float {
      val bounds = sheet.getUnclippedBoundsInRoot()
      return (bounds.bottom - bounds.top).value
    }
    fun assertAnchoredToBottom(label: String) {
      val bounds = sheet.assertIsDisplayed().fetchSemanticsNode().screenBounds()
      assertEquals("Sheet bottom ($label)", host.bottom, bounds.bottom, tolerancePx)
    }
    assertAnchoredToBottom("Immersive")
    val immersiveHeight = sheetHeight()
    for ((size, fraction) in listOf(
      XopcSheetPreset.Large to 0.90f,
      XopcSheetPreset.Medium to 0.72f,
      XopcSheetPreset.Compact to 0.50f,
    )) {
      rule.runOnIdle { preset.value = size }
      assertAnchoredToBottom(size.name)
      assertEquals(immersiveHeight * fraction / 0.94f, sheetHeight(), 2f)
    }
    rule.onNodeWithText("Last action").performScrollTo().assertIsDisplayed()
  }

  @Test fun mobilePreviewSheetAnchorsToBottomAtDrawerHeight() {
    rule.setContent {
      Box(Modifier.fillMaxSize().testTag("preview-host"))
      MobilePreviewSheet(onClose = {}, modifier = Modifier.testTag("preview-drawer"), heightFraction = 0.92f) {
        Text("Preview content")
      }
    }

    val host = rule.onNodeWithTag("preview-host").fetchSemanticsNode().screenBounds()
    val drawer = rule.onNodeWithTag("preview-drawer").assertIsDisplayed().fetchSemanticsNode().screenBounds()
    val tolerance = with(rule.density) { 2.dp.toPx() }
    assertEquals("Preview drawer bottom", host.bottom, drawer.bottom, tolerance)
    assertEquals("Preview drawer height", host.height * 0.92f, drawer.height, tolerance)
    assertEquals("Preview drawer left", host.left, drawer.left, tolerance)
    assertEquals("Preview drawer width", host.width, drawer.width, tolerance)
  }

  @Test fun htmlFilePreviewSpansFullPreviewDrawerWidth() {
    val htmlBytes = "<!doctype html><html><head></head><body><p>Hello</p></body></html>".toByteArray(Charsets.UTF_8)
    rule.setContent {
      Box(Modifier.fillMaxSize().testTag("preview-host"))
      MobilePreviewSheet(onClose = {}, modifier = Modifier.testTag("preview-drawer"), heightFraction = 0.95f) {
        FilePreviewContent("report.html", "text/html", htmlBytes, modifier = Modifier.fillMaxSize())
      }
    }

    val host = rule.onNodeWithTag("preview-host").fetchSemanticsNode().screenBounds()
    val htmlBox = rule.onNodeWithTag("file-preview-html").assertIsDisplayed().fetchSemanticsNode().screenBounds()
    val tolerance = with(rule.density) { 2.dp.toPx() }
    assertEquals("HTML preview left", host.left, htmlBox.left, tolerance)
    assertEquals("HTML preview width", host.width, htmlBox.width, tolerance)
  }
}
