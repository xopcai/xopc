package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationRepository
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatTimeFormatterTest {
  private fun epochMs(year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int = 0): Long =
    ZonedDateTime.of(year, month, day, hour, minute, second, 0, ZoneOffset.UTC).toInstant().toEpochMilli()

  @Test
  fun separatorThresholdMatches30MinuteAndDayBoundaryRules() {
    val morning = epochMs(2026, 9, 22, 9, 0)
    assertFalse(ChatTimeFormatter.shouldShowSeparator(null, null, ZoneOffset.UTC))
    assertFalse(ChatTimeFormatter.shouldShowSeparator(0L, null, ZoneOffset.UTC))
    assertTrue(ChatTimeFormatter.shouldShowSeparator(morning, null, ZoneOffset.UTC))
    assertFalse(ChatTimeFormatter.shouldShowSeparator(morning + 29L * 60_000L + 59_000L, morning, ZoneOffset.UTC))
    assertTrue(ChatTimeFormatter.shouldShowSeparator(morning + 30L * 60_000L, morning, ZoneOffset.UTC))

    val lateNight = epochMs(2026, 9, 22, 23, 59)
    val nextDay = epochMs(2026, 9, 23, 0, 1)
    assertTrue(ChatTimeFormatter.shouldShowSeparator(nextDay, lateNight, ZoneOffset.UTC))
    assertFalse(ChatTimeFormatter.shouldShowSeparator(morning - 5L * 60_000L, morning, ZoneOffset.UTC))
  }

  @Test
  fun separatorLabelsSkipMissingTimestampsWithoutResettingAnchor() {
    val first = epochMs(2026, 9, 22, 9, 0)
    val now = first + 10L * 60_000L
    val timestamps = listOf(null, first, null, first + 10L * 60_000L, first + 45L * 60_000L)
    val labels = timestamps.indices.map { index ->
      ChatTimeFormatter.separatorLabel(index, now, Locale.SIMPLIFIED_CHINESE, ZoneOffset.UTC, true) { timestamps[it] }
    }
    assertNull(labels[0])
    assertTrue(labels[1]?.startsWith("今天 ") == true)
    assertNull(labels[2])
    assertNull(labels[3])
    assertTrue(labels[4]?.startsWith("今天 ") == true)
  }

  @Test
  fun longTimelineReadsOnlyNeighboringTimestamps() {
    val visited = mutableListOf<Int>()
    val label = ChatTimeFormatter.separatorLabel(9999, 1_700_000_000_000L, Locale.US, ZoneOffset.UTC, true) {
      visited.add(it)
      1_700_000_000_000L + it
    }
    assertNull(label)
    assertEquals(listOf(9999, 9998), visited)
  }

  @Test
  fun formatsTodayYesterdaySameYearAndCrossYearAcrossLocales() {
    val now = epochMs(2026, 11, 30, 14, 0)
    val today = epochMs(2026, 11, 30, 9, 5)
    val yesterday = epochMs(2026, 11, 29, 18, 20)
    val sameYear = epochMs(2026, 8, 15, 8, 30)
    val previousYear = epochMs(2025, 11, 28, 18, 20)

    assertEquals("今天 09:05", ChatTimeFormatter.formatSeparator(today, now, Locale.SIMPLIFIED_CHINESE, ZoneOffset.UTC, true))
    assertEquals("昨天 18:20", ChatTimeFormatter.formatSeparator(yesterday, now, Locale.SIMPLIFIED_CHINESE, ZoneOffset.UTC, true))
    assertEquals("8月15日 08:30", ChatTimeFormatter.formatSeparator(sameYear, now, Locale.SIMPLIFIED_CHINESE, ZoneOffset.UTC, true))
    assertEquals("2025年11月28日 18:20", ChatTimeFormatter.formatSeparator(previousYear, now, Locale.SIMPLIFIED_CHINESE, ZoneOffset.UTC, true))

    assertEquals("Today 09:05", ChatTimeFormatter.formatSeparator(today, now, Locale.US, ZoneOffset.UTC, true))
    assertEquals("Yesterday 18:20", ChatTimeFormatter.formatSeparator(yesterday, now, Locale.US, ZoneOffset.UTC, true))
    assertFalse(ChatTimeFormatter.formatSeparator(sameYear, now, Locale.US, ZoneOffset.UTC, true).contains("2026"))
    assertTrue(ChatTimeFormatter.formatSeparator(previousYear, now, Locale.US, ZoneOffset.UTC, true).contains("2025"))
  }

  @Test
  fun parseHistoryDecodesTimestampsAndPreservesEarliestInMergedAssistantTurn() {
    val id = "00000000-0000-0000-0000-000000000001"
    val raw = """
      {
        "session": {
          "key": "$id",
          "messages": [
            {"id":"m1","role":"user","content":"numeric","timestamp":1784064000000},
            {"id":"m2","role":"assistant","turnId":"t1","content":"part 1","timestamp":"2026-07-14T21:20:01.000Z"},
            {"id":"m3","role":"assistant","turnId":"t1","content":"part 2","timestamp":1784064005000},
            {"id":"m4","role":"user","content":"seconds","timestamp":1784064002},
            {"id":"m5","role":"assistant","content":"invalid","timestamp":0},
            {"id":"m6","role":"user","content":"missing"}
          ]
        },
        "pagination": {"hasMore": false}
      }
    """.trimIndent()

    val history = ConversationRepository.parseHistory(id, raw)
    assertEquals(5, history.messages.size)
    assertEquals(1_784_064_000_000L, history.messages[0].timestampMs)
    assertEquals(1_784_064_001_000L, history.messages[1].timestampMs)
    assertEquals(1_784_064_002_000L, history.messages[2].timestampMs)
    assertNull(history.messages[3].timestampMs)
    assertNull(history.messages[4].timestampMs)
  }

  @Test
  fun streamMergePreservesTimestampFromExistingTurn() {
    val saved = listOf(ConversationMessage("a1", "assistant", "first", turnId = "t1", timestampMs = 1_784_064_001_000L))
    val live = listOf(ConversationMessage("a2", "assistant", "second", turnId = "t1", answerConfirmed = true, timestampMs = 1_784_064_009_000L))
    val merged = chatPresentationMessages(saved, live)
    assertEquals(1, merged.size)
    assertEquals(1_784_064_001_000L, merged[0].timestampMs)
  }
}
