package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ChatHistorySyncTest {
  private val conversationId = "11111111-2222-3333-4444-555555555555"

  @Test fun mergesUnchangedAndDeltaWirePayloadsWhilePreservingOlderCursor() {
    val cached = """{"session":{"key":"$conversationId","transcriptId":"t1","name":"Old title",
      "messages":[{"id":"row-20","role":"user","content":"first question"}]},
      "pagination":{"hasMore":true,"nextBeforeCursor":"20","revision":20,"syncMode":"snapshot","syncToken":"v1:t1:20:20:500:0-0"}}"""

    assertEquals("v1:t1:20:20:500:0-0", ConversationRepository.extractWireSyncToken(cached))

    val unchanged = """{"session":{"key":"$conversationId","transcriptId":"t1","name":"Renamed",
      "messages":[]},
      "pagination":{"hasMore":false,"revision":20,"syncMode":"unchanged","syncToken":"v1:t1:20:20:500:0-0"}}"""
    val afterUnchanged = ConversationRepository.mergeIncrementalHistoryWire(cached, unchanged)
    val parsedUnchanged = ConversationRepository.parseHistory(conversationId, afterUnchanged)
    assertEquals(listOf("first question"), parsedUnchanged.messages.map { it.text })
    assertEquals("20", parsedUnchanged.nextBeforeCursor)
    assertEquals("v1:t1:20:20:500:0-0", parsedUnchanged.syncToken)

    val delta = """{"session":{"key":"$conversationId","transcriptId":"t1","name":"Renamed",
      "messages":[{"id":"row-21","role":"assistant","content":"new reply"}]},
      "pagination":{"hasMore":false,"revision":21,"syncMode":"delta","syncToken":"v1:t1:21:21:620:0-0"}}"""
    val afterDelta = ConversationRepository.mergeIncrementalHistoryWire(afterUnchanged, delta)
    val parsedDelta = ConversationRepository.parseHistory(conversationId, afterDelta)
    assertEquals(listOf("first question", "new reply"), parsedDelta.messages.map { it.text })
    assertEquals("20", parsedDelta.nextBeforeCursor)
    assertEquals(21L, parsedDelta.lastSeq)
    assertEquals("v1:t1:21:21:620:0-0", parsedDelta.syncToken)
  }

  @Test fun replacesCachedHistoryOnSnapshotOrTranscriptMismatch() {
    val cached = """{"session":{"key":"$conversationId","transcriptId":"t1",
      "messages":[{"id":"row-1","role":"user","content":"before reset"}]},
      "pagination":{"hasMore":true,"nextBeforeCursor":"5","revision":10,"syncMode":"snapshot","syncToken":"v1:t1:10:10:100:0-0"}}"""
    val resetSnapshot = """{"session":{"key":"$conversationId","transcriptId":"t2",
      "messages":[{"id":"row-1","role":"user","content":"after reset"}]},
      "pagination":{"hasMore":false,"revision":1,"syncMode":"snapshot","syncToken":"v1:t2:1:1:40:0-0"}}"""
    val merged = ConversationRepository.mergeIncrementalHistoryWire(cached, resetSnapshot)
    val parsed = ConversationRepository.parseHistory(conversationId, merged)
    assertEquals("t2", parsed.transcriptId)
    assertEquals(listOf("after reset"), parsed.messages.map { it.text })
    assertNull(parsed.nextBeforeCursor)
  }

  @Test fun parseHistoryAcceptsMoreThan100CompactMessagesFromToolHeavyConversations() {
    val rows = (1..250).joinToString(",") { i ->
      if (i % 5 == 1) """{"id":"row-$i","role":"user","content":"Question $i"}"""
      else """{"id":"row-$i","role":"assistant","turnId":"turn-${(i - 1) / 5}","content":"Step $i","rawContent":[{"type":"text","text":"Step $i","presentation":"answer"}]}"""
    }
    val raw = """{"session":{"key":"$conversationId","transcriptId":"t1","messages":[$rows]},"pagination":{"hasMore":true,"nextBeforeCursor":"120"}}"""
    val parsed = ConversationRepository.parseHistory(conversationId, raw)
    assertEquals("t1", parsed.transcriptId)
    assertEquals("120", parsed.nextBeforeCursor)
    assertEquals(100, parsed.messages.size) // 50 user + 50 grouped assistant turns
  }

  @Test fun mergeIncrementalHistoryWireOrNullReturnsNullOnUnchangedMismatchAndOverflow() {
    val cached = """{"session":{"key":"$conversationId","transcriptId":"t1",
      "messages":[{"id":"row-1","role":"user","content":"hello"}]},
      "pagination":{"hasMore":false,"revision":1,"syncMode":"snapshot","syncToken":"v1:t1:1:1:10:0-0"}}"""
    val mismatchedUnchanged = """{"session":{"key":"$conversationId","transcriptId":"t2",
      "messages":[]},
      "pagination":{"hasMore":false,"revision":1,"syncMode":"unchanged","syncToken":"v1:t2:1:1:10:0-0"}}"""
    assertNull(ConversationRepository.mergeIncrementalHistoryWireOrNull(cached, mismatchedUnchanged))

    val manyCached = (1..495).joinToString(",") { i -> """{"id":"c-$i","role":"user","content":"m$i"}""" }
    val manyDelta = (1..15).joinToString(",") { i -> """{"id":"d-$i","role":"user","content":"n$i"}""" }
    val largeCached = """{"session":{"key":"$conversationId","transcriptId":"t1","messages":[$manyCached]},"pagination":{"hasMore":false,"revision":495,"syncMode":"snapshot"}}"""
    val overflowDelta = """{"session":{"key":"$conversationId","transcriptId":"t1","messages":[$manyDelta]},"pagination":{"hasMore":false,"revision":510,"syncMode":"delta"}}"""
    assertNull(ConversationRepository.mergeIncrementalHistoryWireOrNull(largeCached, overflowDelta))
  }

  @Test fun parseHistoryHandlesMalformedRowsStartsNewBubbleAndFileIdMedia() {
    val raw = """{"session":{"key":"$conversationId","transcriptId":"t1","messages":[
      "corrupt-entry",
      {"id":"a1","role":"assistant","turnId":"turn-1","content":"First bubble","rawContent":[{"type":"text","text":"First bubble","presentation":""}]},
      {"id":"a2","role":"assistant","turnId":"turn-1","startsNewBubble":true,"content":"Second bubble"},
      {"id":"u1","role":"user","content":"","media":[{"id":"m1","fileName":"report.pdf","type":"file","fileId":"file-123"}]}
    ]}}"""
    val parsed = ConversationRepository.parseHistory(conversationId, raw)
    assertEquals(3, parsed.messages.size)
    assertEquals("First bubble", parsed.messages[0].text)
    assertEquals("Second bubble", parsed.messages[1].text)
    assertEquals("report.pdf", parsed.messages[2].media.single().name)
    assertEquals("file-123", parsed.messages[2].media.single().fileId)
  }

  @Test fun parseListAllowsEmptyMobilePageWithStaleNextCursorAndTransportAllowsWildcardQuery() {
    val page = ConversationRepository.parseList(
      """{"view":"mobile","items":[],"hasMore":true,"nextCursor":"stale-cursor"}""",
    )
    assertEquals(false, page.hasMore)
    assertNull(page.nextCursor)
    assertEquals("/api/sessions?search=foo*bar", GatewayTransport.apiPath("/api/sessions?search=foo*bar"))
    assertEquals("/api/sessions?search=foo%2Abar", GatewayTransport.apiPath("/api/sessions?search=foo%2Abar"))
  }
}
