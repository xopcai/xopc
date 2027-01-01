package ai.xopc.mobile.ui.main

import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.text.TextRange
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatSelectionHelperTest {
  @Test
  fun computesParagraphRangesAcrossBlankLines() {
    val text = "First paragraph.\n\nSecond paragraph line.\nThird line."
    val ranges = computeSelectionParagraphRanges(text)
    assertEquals(3, ranges.size)
    assertEquals("First paragraph.", text.substring(ranges[0].start, ranges[0].end))
    assertEquals("Second paragraph line.", text.substring(ranges[1].start, ranges[1].end))
    assertEquals("Third line.", text.substring(ranges[2].start, ranges[2].end))
  }

  @Test
  fun expandsPartialSelectionToEnclosingParagraph() {
    val text = "First paragraph.\nSecond paragraph with words.\nThird line."
    val wordStart = text.indexOf("with")
    val wordRange = TextRange(wordStart, wordStart + 4)
    assertTrue(canExpandSelectionToParagraph(text, wordRange))
    val expanded = expandSelectionToParagraph(text, wordRange)
    assertEquals("Second paragraph with words.", text.substring(expanded!!.start, expanded.end))
    assertFalse(canExpandSelectionToParagraph(text, expanded))
  }

  @Test
  fun avoidsJumpingToFirstLineOnLongTextWithoutAnchor() {
    val longText = buildString {
      repeat(10) { idx ->
        append("Paragraph $idx with plenty of words so total length exceeds 160 characters easily.\n")
      }
    }.trimEnd()
    assertEquals(TextRange.Zero, initialSelectionRange(longText, anchorFraction = null))

    val anchored = initialSelectionRange(longText, anchorFraction = 0.75f)
    assertFalse(anchored.collapsed)
    assertTrue(longText.substring(anchored.start, anchored.end).startsWith("Paragraph 7"))
  }

  @Test
  fun selectsShortTextInFull() {
    val shortText = "Short assistant reply."
    assertEquals(TextRange(0, shortText.length), initialSelectionRange(shortText, anchorFraction = null))
  }

  @Test
  fun scrollFriendlySelectionViewConfigurationDisablesDoubleTapWhilePreservingLongPressAndSlop() {
    val base = object : ViewConfiguration {
      override val longPressTimeoutMillis: Long = 400L
      override val doubleTapTimeoutMillis: Long = 300L
      override val doubleTapMinTimeMillis: Long = 40L
      override val touchSlop: Float = 18f
      override val maximumFlingVelocity: Float = 8000f
    }
    val wrapped = ScrollFriendlySelectionViewConfiguration(base)
    assertEquals(0L, wrapped.doubleTapTimeoutMillis)
    assertEquals(400L, wrapped.longPressTimeoutMillis)
    assertEquals(40L, wrapped.doubleTapMinTimeMillis)
    assertEquals(18f, wrapped.touchSlop, 0f)
    assertEquals(8000f, wrapped.maximumFlingVelocity, 0f)
  }

  @Test
  fun selectionMenuLifecycleTrackerHandlesOverlappingShowAndResetWithoutFlicker() {
    val tracker = ChatSelectionMenuLifecycleTracker()
    assertFalse(tracker.isActive)

    assertTrue(tracker.onSessionStart())
    assertTrue(tracker.isActive)

    // Overlapping session (e.g., selection handle drag re-showing toolbar before old coroutine ends)
    assertFalse(tracker.onSessionStart())
    assertTrue(tracker.isActive)

    // Ending first session while second is active keeps selection active.
    assertFalse(tracker.onSessionEnd())
    assertTrue(tracker.isActive)

    // Ending final session transitions back to inactive.
    assertTrue(tracker.onSessionEnd())
    assertFalse(tracker.isActive)

    // Extra end calls are no-ops.
    assertFalse(tracker.onSessionEnd())

    // Reset reports whether a session was active.
    assertFalse(tracker.reset())
    assertTrue(tracker.onSessionStart())
    assertTrue(tracker.reset())
    assertFalse(tracker.isActive)
  }

  @Test
  fun actionModeTrackerTracksOwnerHandoffAndOverlappingModesWithoutStaleLock() {
    XopcActionModeTracker.resetForTest()
    val ownerA = Any()
    val ownerB = Any()
    val mode1 = Any()
    val mode2 = Any()

    // Non-chat ActionMode (e.g., composer input paste menu) does not activate any chat message.
    XopcActionModeTracker.onStarted(mode1)
    assertFalse(XopcActionModeTracker.isOwnerActive(ownerA))
    XopcActionModeTracker.onFinished(mode1)

    // Message A builds context menu and starts floating ActionMode.
    XopcActionModeTracker.markMenuOwner(ownerA)
    XopcActionModeTracker.onStarted(mode1)
    assertTrue(XopcActionModeTracker.isOwnerActive(ownerA))
    assertFalse(XopcActionModeTracker.isOwnerActive(ownerB))

    // Selecting directly in Message B overlaps mode2 before mode1 finishes.
    XopcActionModeTracker.markMenuOwner(ownerB)
    XopcActionModeTracker.onStarted(mode2)
    XopcActionModeTracker.onFinished(mode1)
    assertFalse(XopcActionModeTracker.isOwnerActive(ownerA))
    assertTrue(XopcActionModeTracker.isOwnerActive(ownerB))

    // Finishing final ActionMode clears ownership so subsequent non-chat ActionModes stay isolated.
    XopcActionModeTracker.onFinished(mode2)
    assertFalse(XopcActionModeTracker.isOwnerActive(ownerB))
    XopcActionModeTracker.onStarted(Any())
    assertFalse(XopcActionModeTracker.isOwnerActive(ownerB))

    XopcActionModeTracker.resetForTest()
  }
}
