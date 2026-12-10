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
}
