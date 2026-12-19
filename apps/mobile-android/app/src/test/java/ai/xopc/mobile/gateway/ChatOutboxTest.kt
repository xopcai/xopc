package ai.xopc.mobile.gateway

import java.io.IOException
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class ChatOutboxTest {
  private val disk = mutableMapOf<String, String>()
  private val profile = GatewayProfile("gw", "gateway", "public", "device", emptyList(), "")
  private fun store() = ChatOutbox(disk::get) { key, value -> disk[key] = value }
  private fun input(conversation: String) = QueuedChatInput(conversation, "transcript",
    PendingInput(UUID.randomUUID().toString(), "same", contextRefs = listOf(ConversationContextRef("note", "note1", "1", "note"))))

  @Test fun restartRetainsOrderScopeAndAmbiguousIdentity() {
    val first = input("chat")
    val second = input("chat")
    val queue = store()
    queue.enqueue(profile, first)
    queue.enqueue(profile, first)
    queue.enqueue(profile, second)
    queue.markAttempted(profile, first.input.clientMessageId)
    assertTrue(store().list(profile.copy(deviceId = "other")).isEmpty())
    assertTrue(store().list(profile.copy(gatewayId = "other")).isEmpty())
    assertEquals(listOf(first.copy(attempted = true), second), store().list(profile))
    store().finish(profile, first.input.clientMessageId)
    assertEquals(second, ChatOutbox.next(store().list(profile)))
  }

  @Test fun firstReceiptBindsFollowUpsAndTaskIdentitySurvivesRestart() {
    val first = input("draft").copy(transcriptId = "", startsConversation = true)
    val follow = input("draft").copy(transcriptId = "", startsConversation = true)
    val task = input("other").let { it.copy(input = it.input.copy(taskId = "task")) }
    val queue = store()
    listOf(first, follow, task).forEach { queue.enqueue(profile, it) }
    store().finish(profile, first.input.clientMessageId, transcript = "created")
    assertEquals(listOf(follow.copy(transcriptId = "created", startsConversation = false), task), store().list(profile))
  }

  @Test fun uploadRetriesOnlyInterruptedChunkWithSameIdentity() {
    val bytes = ByteArray(262150)
    val requests = mutableListOf<org.json.JSONObject>()
    val result = uploadChunks("", "file", bytes, sleep = {}) { raw ->
      requests.add(org.json.JSONObject(raw))
      when (requests.size) {
        1 -> """{"offset":262144}"""
        2 -> throw IOException()
        else -> """{"offset":262150,"resource":{"name":"file"}}"""
      }
    }
    assertEquals("file", result.getString("name"))
    assertEquals(listOf(0, 262144, 262144), requests.map { it.getInt("offset") })
    assertEquals(1, requests.map { it.getString("uploadId") }.distinct().size)
    assertEquals(requests[1].getString("data"), requests[2].getString("data"))
  }

  @Test fun rejectionParksOnlyTheAffectedConversation() {
    val first = input("one")
    val second = input("one")
    val other = input("two")
    val queue = store()
    listOf(first, second, other).forEach { queue.enqueue(profile, it) }
    queue.finish(profile, first.input.clientMessageId, failed = true)
    assertEquals(other, ChatOutbox.next(store().list(profile)))
    queue.retry(profile, first.input.clientMessageId)
    assertEquals(first.copy(failed = false), ChatOutbox.next(store().list(profile)))
    assertTrue(ChatOutbox.interrupted(IOException()))
    assertTrue(ChatOutbox.interrupted(GatewayHttpException(503)))
    assertFalse(ChatOutbox.interrupted(GatewayHttpException(409)))
    assertFalse(ChatOutbox.interrupted(GatewayHttpException(403)))
  }
}
