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
      toolLabel = "分析代码仓库",
      toolTarget = "xopcai/xopc",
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
      progress.liveDisplayLines(isAssistant = true, placeholderText = "正在思考"),
    )
    assertEquals(
      listOf("正在分析代码仓库 xopcai/xopc", "正在梳理项目结构"),
      progress.liveDisplayLines(isAssistant = false, placeholderText = "正在思考"),
    )
  }

  @Test
  fun buildsUnifiedChronologicalTimelineWithMilestonesAndGroupedToolSteps() {
    var progress = AssistantRunProgress(runId = "run-2")
    progress = progress
      // Opener is NOT added as a drawer milestone
      .apply(RunStreamEvent("run-2", "c", "run_start", null, null, null,
        liveStatus = LiveExecutionStatus(seq = 1, phase = "analyzing", source = "opener", text = "正在分析代码与架构", ambientText = "正在分析代码架构")))
      // Thinking heading becomes a milestone
      .apply(RunStreamEvent("run-2", "c", "progress", null, null, null, stage = "thinking",
        liveStatus = LiveExecutionStatus(seq = 2, phase = "thinking", source = "thinking", text = "正在梳理移动端现状", ambientText = "正在梳理思路")))
      // Internal discovery tool is hidden
      .apply(RunStreamEvent("run-2", "c", "tool_start", null, null, null, toolCallId = "d1", toolName = "tool_search", toolInternal = true))
      .apply(RunStreamEvent("run-2", "c", "tool_end", null, null, null, status = "success", toolCallId = "d1", toolInternal = true))
      // Adjacent repeated tool calls collapse and self-heal
      .apply(RunStreamEvent("run-2", "c", "tool_start", null, null, null, toolCallId = "c1", toolName = "exec_command", toolLabel = "检索代码库实现", toolAmbientLabel = "查找相关内容"))
      .apply(RunStreamEvent("run-2", "c", "tool_end", null, null, null, status = "error", toolCallId = "c1", toolDetail = "退出码 1", toolDurationMs = 300))
      .apply(RunStreamEvent("run-2", "c", "tool_start", null, null, null, toolCallId = "c2", toolName = "exec_command", toolLabel = "检索代码库实现", toolAmbientLabel = "查找相关内容"))
      .apply(RunStreamEvent("run-2", "c", "tool_end", null, null, null, status = "success", toolCallId = "c2", toolDurationMs = 900))
      // Incremental tool_update refines target
      .apply(RunStreamEvent("run-2", "c", "tool_start", null, null, null, toolCallId = "c3", toolName = "exec_command", toolLabel = "运行自动化测试"))
      .apply(RunStreamEvent("run-2", "c", "progress", null, null, null, stage = "tool_update", toolCallId = "c3", toolLabel = "运行自动化测试", toolTarget = "pnpm test"))
      .apply(RunStreamEvent("run-2", "c", "tool_end", null, null, null, status = "error", toolCallId = "c3", toolDetail = "已超时", toolDurationMs = 1500))
      // Active narrator milestone remains running at the tail
      .apply(RunStreamEvent("run-2", "c", "progress", null, null, null, stage = "narrator",
        liveStatus = LiveExecutionStatus(seq = 3, phase = "verifying", source = "narrator", text = "正在核对关键细节", ambientText = "正在核对细节")))

    val agentRows = progress.executionDrawerRows(isAssistant = false)
    assertEquals(
      listOf(
        LiveStepRow(id = "ms:2", kind = "milestone", title = "梳理移动端现状", target = null, count = 1, meta = null, status = "done"),
        LiveStepRow(id = "c1", kind = "tool", title = "检索代码库实现", target = null, count = 2, meta = "1.2s", status = "done"),
        LiveStepRow(id = "c3", kind = "tool", title = "运行自动化测试", target = "pnpm test", count = 1, meta = "已超时 · 1.5s", status = "error"),
        LiveStepRow(id = "ms:3", kind = "milestone", title = "正在核对关键细节", target = null, count = 1, meta = null, status = "running"),
      ),
      agentRows,
    )

    val adaRows = progress.executionDrawerRows(isAssistant = true)
    assertEquals(
      listOf(
        LiveStepRow(id = "ms:2", kind = "milestone", title = "梳理思路", target = null, count = 1, meta = null, status = "done"),
        LiveStepRow(id = "c1", kind = "tool", title = "查找相关内容", target = null, count = 2, meta = null, status = "done"),
        LiveStepRow(id = "c3", kind = "tool", title = "运行自动化测试", target = null, count = 1, meta = null, status = "error"),
        LiveStepRow(id = "ms:3", kind = "milestone", title = "正在核对细节", target = null, count = 1, meta = null, status = "running"),
      ),
      adaRows,
    )
  }
}
