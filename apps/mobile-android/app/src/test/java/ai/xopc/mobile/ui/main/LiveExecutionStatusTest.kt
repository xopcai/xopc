package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.LiveExecutionStatus
import ai.xopc.mobile.gateway.RunStreamEvent
import org.junit.Assert.assertEquals
import org.junit.Test

class LiveExecutionStatusTest {
  @Test
  fun projectsCalmAdaLinesAndSpecificWorkAgentLines() {
    val event = RunStreamEvent(
      runId = "run-1",
      conversationId = "conv-1",
      type = "tool_start",
      messageId = "msg-1",
      delta = null,
      offset = null,
      toolCallId = "call-1",
      toolName = "web_fetch",
      liveStatus = LiveExecutionStatus(
        seq = 2,
        phase = "analyzing",
        text = "正在分析代码仓库 xopcai/xopc",
        ambientText = "正在分析代码仓库",
        carouselHints = listOf("正在分析代码仓库 xopcai/xopc", "正在梳理项目结构"),
        ambientHints = listOf("正在分析代码仓库", "正在梳理核心内容"),
        locale = "zh",
      ),
    )

    val progress = AssistantRunProgress(runId = "run-1").apply(event)
    assertEquals(
      listOf("正在分析代码仓库", "正在梳理核心内容"),
      progress.liveDisplayLines(isAssistant = true, fallbackText = "正在思考"),
    )
    assertEquals(
      listOf("正在分析代码仓库 xopcai/xopc", "正在梳理项目结构"),
      progress.liveDisplayLines(isAssistant = false, fallbackText = "正在思考"),
    )
  }

  @Test
  fun fallsBackCleanlyWhenLegacyGatewayOmitsLiveStatus() {
    val progress = AssistantRunProgress(runId = "run-2")
    assertEquals(
      listOf("正在思考"),
      progress.liveDisplayLines(isAssistant = true, fallbackText = "正在思考…"),
    )
  }

  @Test
  fun recognizesBrowserAndLegacyBrowserUseInLiveActivityClassifier() {
    for (toolName in listOf("browser", "browser_use")) {
      val tool = LiveToolActivity(id = "t1", toolName = toolName)
      assertEquals(
        AssistantAmbientStatus("🌐", ai.xopc.mobile.R.string.assistant_ambient_browser),
        AssistantLiveActivityClassifier.assistantAmbientStatus(tool),
      )
      assertEquals(
        ai.xopc.mobile.R.string.agent_live_browser,
        AssistantLiveActivityClassifier.agentStatusResId("running", tool),
      )
    }
  }
}
