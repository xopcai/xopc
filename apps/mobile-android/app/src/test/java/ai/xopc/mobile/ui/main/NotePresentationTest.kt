package ai.xopc.mobile.ui.main

import java.util.Calendar
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotePresentationTest {

  private val utc = TimeZone.getTimeZone("UTC")

  private fun epochUtc(year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int = 42): Long =
    Calendar.getInstance(utc).apply {
      set(Calendar.YEAR, year)
      set(Calendar.MONTH, month - 1)
      set(Calendar.DAY_OF_MONTH, day)
      set(Calendar.HOUR_OF_DAY, hour)
      set(Calendar.MINUTE, minute)
      set(Calendar.SECOND, second)
      set(Calendar.MILLISECOND, 0)
    }.timeInMillis

  @Test
  fun formatNoteRelativeTimestampFormatsTodayYesterdaySameYearAndOtherYearWithoutSeconds() {
    val now = epochUtc(2026, 4, 15, 18, 30, 55)

    val today = epochUtc(2026, 4, 15, 9, 5, 59)
    assertEquals("今天 09:05", formatNoteRelativeTimestamp(today, isChinese = true, nowMs = now, timeZone = utc))
    assertEquals("Today 09:05", formatNoteRelativeTimestamp(today, isChinese = false, nowMs = now, timeZone = utc))

    val yesterday = epochUtc(2026, 4, 14, 22, 40, 33)
    assertEquals("昨天 22:40", formatNoteRelativeTimestamp(yesterday, isChinese = true, nowMs = now, timeZone = utc))
    assertEquals("Yesterday 22:40", formatNoteRelativeTimestamp(yesterday, isChinese = false, nowMs = now, timeZone = utc))

    val sameYear = epochUtc(2026, 2, 8, 14, 12, 19)
    assertEquals("2月8日 14:12", formatNoteRelativeTimestamp(sameYear, isChinese = true, nowMs = now, timeZone = utc))
    assertEquals("Feb 8, 14:12", formatNoteRelativeTimestamp(sameYear, isChinese = false, nowMs = now, timeZone = utc))

    val otherYear = epochUtc(2025, 12, 31, 23, 59, 58)
    assertEquals("2025年12月31日 23:59", formatNoteRelativeTimestamp(otherYear, isChinese = true, nowMs = now, timeZone = utc))
    assertEquals("Dec 31, 2025 23:59", formatNoteRelativeTimestamp(otherYear, isChinese = false, nowMs = now, timeZone = utc))

    // Cross-year yesterday: Jan 1 -> Dec 31 of previous year
    val newYearNow = epochUtc(2026, 1, 1, 8, 0, 0)
    assertEquals("昨天 23:59", formatNoteRelativeTimestamp(otherYear, isChinese = true, nowMs = newYearNow, timeZone = utc))
    assertEquals("Yesterday 23:59", formatNoteRelativeTimestamp(otherYear, isChinese = false, nowMs = newYearNow, timeZone = utc))

    // Midnight boundary and leap-year yesterday (Mar 1 -> Feb 29)
    val midnight = epochUtc(2026, 4, 15, 0, 0, 0)
    assertEquals("今天 00:00", formatNoteRelativeTimestamp(midnight, isChinese = true, nowMs = now, timeZone = utc))
    assertEquals("Today 00:00", formatNoteRelativeTimestamp(midnight, isChinese = false, nowMs = now, timeZone = utc))
    val leapMar1 = epochUtc(2024, 3, 1, 0, 1, 0)
    val leapFeb29 = epochUtc(2024, 2, 29, 23, 59, 0)
    assertEquals("昨天 23:59", formatNoteRelativeTimestamp(leapFeb29, isChinese = true, nowMs = leapMar1, timeZone = utc))
    assertEquals("Yesterday 23:59", formatNoteRelativeTimestamp(leapFeb29, isChinese = false, nowMs = leapMar1, timeZone = utc))

    // Non-positive timestamps return empty string instead of 1970 epoch
    assertEquals("", formatNoteRelativeTimestamp(0L, isChinese = true, nowMs = now, timeZone = utc))
    assertEquals("", formatNoteRelativeTimestamp(-1L, isChinese = false, nowMs = now, timeZone = utc))
  }

  @Test
  fun countNoteCharactersCountsReadableCharactersIgnoringMarkdownSyntax() {
    assertEquals(0, countNoteCharacters(""))
    assertEquals(0, countNoteCharacters("   \n\t  "))
    assertEquals(4, countNoteCharacters("你好世界"))
    assertEquals(10, countNoteCharacters("Hello world"))
    val md = """
      # 标题
      - [x] **加粗** 和 ==高亮==
      ---
      ```kotlin
      val x = 1
      ```
    """.trimIndent()
    // 标题(2) + 加粗(2) + 和(1) + 高亮(2) + valx=1(6) = 13
    assertEquals(13, countNoteCharacters(md))
  }

  @Test
  fun shouldShowNoteHeaderSearchChecksHeadingsAndLengthThreshold() {
    assertFalse(shouldShowNoteHeaderSearch(""))
    assertFalse(shouldShowNoteHeaderSearch("Short note without headings"))
    assertTrue(shouldShowNoteHeaderSearch("# Heading\nShort"))
    assertTrue(shouldShowNoteHeaderSearch("a".repeat(240)))
    assertFalse(shouldShowNoteHeaderSearch("a".repeat(239)))
    // Headings inside fenced code blocks should not trigger header search on short notes
    assertFalse(
      shouldShowNoteHeaderSearch(
        """
        ```bash
        # shell comment
        echo hi
        ```
        """.trimIndent(),
      ),
    )
    assertFalse(
      shouldShowNoteHeaderSearch(
        """
        ~~~python
        # comment inside tilde fence
        print(1)
        ~~~
        """.trimIndent(),
      ),
    )
    assertFalse(
      shouldShowNoteHeaderSearch(
        """
        ````markdown
        ```
        # still inside 4-backtick fence
        ````
        """.trimIndent(),
      ),
    )
    // Inline code span starting with triple backticks is NOT a fenced block opener (CommonMark 4.5)
    assertTrue(
      shouldShowNoteHeaderSearch(
        """
        ```inline```
        # Real Heading
        """.trimIndent(),
      ),
    )
  }

  @Test
  fun parseNoteTagTokensStripsLeadingHashesSupportsChineseCommaAndDeduplicates() {
    assertEquals(
      listOf("work", "urgent", "mobile", "设计"),
      parseNoteTagTokens(" #work , ##urgent，  mobile, #work , ###设计 , , "),
    )
    assertEquals(emptyList<String>(), parseNoteTagTokens("   , ， # , ### "))
  }

  @Test
  fun buildNoteAiAppendMarkdownAvoidsDuplicatingOriginalNote() {
    val original = "# Plan\n\nExisting paragraph."

    // Case 1: appendSection / insertAt(end) already includes original prefix
    val appendedPatch = "$original\n\n## Action Items\n- Ship fix"
    assertEquals(
      "$original\n\n---\n\n## Action Items\n- Ship fix",
      buildNoteAiAppendMarkdown(original, appendedPatch),
    )

    // Case 2: prependSection / insertAt(0) already includes original suffix
    val prependedPatch = "## TL;DR\nSummary line\n\n$original"
    assertEquals(
      "$original\n\n---\n\n## TL;DR\nSummary line",
      buildNoteAiAppendMarkdown(original, prependedPatch),
    )

    // Case 3: full rewrite appends cleanly after divider
    val rewrite = "Concise summary of the plan."
    assertEquals(
      "$original\n\n---\n\n$rewrite",
      buildNoteAiAppendMarkdown(original, rewrite),
    )

    // Case 4: empty original does not prepend divider
    assertEquals("## New\nBody", buildNoteAiAppendMarkdown("   ", "## New\nBody"))

    // Case 5: identical or blank proposal does not duplicate
    assertEquals(original, buildNoteAiAppendMarkdown(original, original))
    assertEquals(original, buildNoteAiAppendMarkdown(original, "   "))
  }

  @Test
  fun deriveAiNewNoteTitleHandlesPreviewCurrentHeadingAndFallback() {
    assertEquals("Custom AI Title", deriveAiNewNoteTitle("Custom AI Title", "Orig", "# Heading"))
    assertEquals("Meeting (AI)", deriveAiNewNoteTitle(null, "Meeting", "Body"))
    assertEquals("Meeting (AI)", deriveAiNewNoteTitle("", "Meeting (AI)", "Body"))
    assertEquals("Extracted Heading", deriveAiNewNoteTitle(null, "", "Intro\n# Extracted Heading\nBody"))
    assertEquals("AI Note", deriveAiNewNoteTitle(null, "  ", "Plain body without heading"))
  }

  @Test
  fun recordingTimestampRefFormatAndParseRoundTrip() {
    val zh = formatRecordingTimestampRef(clipIndex = 1, elapsedMs = 84_000L, isChinese = true)
    assertEquals("[录音1 · 01:24]", zh)
    val parsedZh = parseRecordingTimestampRef(zh)
    assertNotNull(parsedZh)
    assertEquals(1, parsedZh!!.clipIndex)
    assertEquals(84, parsedZh.seconds)
    assertEquals("[录音1 · 01:24]", parsedZh.raw)

    val en = formatRecordingTimestampRef(clipIndex = 2, elapsedMs = 3_723_000L, isChinese = false)
    assertEquals("[Clip 2 · 01:02:03]", en)
    val parsedEn = parseRecordingTimestampRef("See $en for details")
    assertNotNull(parsedEn)
    assertEquals(2, parsedEn!!.clipIndex)
    assertEquals(3723, parsedEn.seconds)
    assertEquals("[Clip 2 · 01:02:03]", parsedEn.raw)

    val multi = findRecordingTimestampRefs("Start [录音1 · 00:10] then [Clip 2 · 02:30] end")
    assertEquals(2, multi.size)
    assertEquals(1, multi[0].second.clipIndex)
    assertEquals(10, multi[0].second.seconds)
    assertEquals(2, multi[1].second.clipIndex)
    assertEquals(150, multi[1].second.seconds)

    val singleDigitHour = parseRecordingTimestampRef("Jump to [录音1 · 1:02:15] now")
    assertNotNull(singleDigitHour)
    assertEquals(1, singleDigitHour!!.clipIndex)
    assertEquals(3735, singleDigitHour.seconds)

    assertNull(parseRecordingTimestampRef("Plain text without ref"))
    assertNull(parseRecordingTimestampRef("[录音0 · 01:20]"))
    assertNull(parseRecordingTimestampRef("[录音1 · 01:99]"))
  }
}
