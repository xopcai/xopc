package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RunStreamEventTest {
  @Test fun preservesCompactNarrationClassification() {
    val data = JSONObject("""{"runId":"run-1","conversationId":"conversation-1","payload":{"messageId":"m","presentation":"narration"}}""")
    val event = RunStreamEvent.parse("run:run-1", "assistant_message_end", data)
    assertEquals("m", event?.messageId)
    assertEquals("narration", event?.presentation)
  }
  @Test fun acceptsOnlyMatchingRunAndConversationEvents() {
    val data = JSONObject("""{"runId":"run-1","conversationId":"conversation-1","payload":{"messageId":"msg-1","delta":"Hello","offset":0}}""")
    val event = RunStreamEvent.parse("run:run-1", "assistant_delta", data)
    assertEquals("conversation-1", event?.conversationId)
    assertEquals("Hello", event?.delta)
    assertEquals(0, event?.offset)
    assertNull(RunStreamEvent.parse("run:run-2", "assistant_delta", data))
    assertNull(RunStreamEvent.parse("run:run-1", "unknown", data))
  }
  @Test fun clarificationEventsTriggerConversationRefresh() {
    val data = JSONObject("""{"runId":"run-1","conversationId":"conversation-1","payload":{"requestId":"q1","question":"Where?","interactionMode":"compose"}}""")
    val event = RunStreamEvent.parse("run:run-1", "clarify_request", data)
    assertEquals("clarify_request", event?.type)
    assertEquals("conversation-1", event?.conversationId)
  }

  @Test fun compactToolLifecycleEventsPreserveSemanticActivityWithoutArgs() {
    val startPayload = JSONObject().put("toolCallId", "t-1").put("toolName", "web_search")
      .put("activity", JSONObject().put("label", "联网检索").put("ambientLabel", "联网查资料").put("target", "SwiftUI"))
    val startData = JSONObject().put("runId", "run-1").put("conversationId", "chat").put("payload", startPayload)
    val start = RunStreamEvent.parse("run:run-1", "tool_start", startData)
    assertEquals("tool_start", start?.type)
    assertEquals("t-1", start?.toolCallId)
    assertEquals("web_search", start?.toolName)
    assertEquals("联网检索", start?.toolLabel)
    assertEquals("联网查资料", start?.toolAmbientLabel)
    assertEquals("SwiftUI", start?.toolTarget)

    val endPayload = JSONObject().put("toolCallId", "t-1").put("toolName", "exec_command").put("status", "error")
      .put("activity", JSONObject().put("label", "运行自动化测试").put("detail", "已超时").put("durationMs", 1500))
    val endData = JSONObject().put("runId", "run-1").put("conversationId", "chat").put("payload", endPayload)
    val end = RunStreamEvent.parse("run:run-1", "tool_end", endData)
    assertEquals("tool_end", end?.type)
    assertEquals("error", end?.status)
    assertEquals("已超时", end?.toolDetail)
    assertEquals(1500L, end?.toolDurationMs)
  }

}
