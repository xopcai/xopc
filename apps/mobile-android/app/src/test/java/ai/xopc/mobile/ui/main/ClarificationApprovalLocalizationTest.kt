package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Test

class ClarificationApprovalLocalizationTest {
  @Test
  fun localizesExternalMessageApprovalInChineseAndPreservesEnglish() {
    assertEquals(
      "通过 send_media 发送外部消息",
      localizeApprovalOperation("Send external message via send_media", isZh = true),
    )
    assertEquals(
      "Send external message via send_media",
      localizeApprovalOperation("Send external message via send_media", isZh = false),
    )
    assertEquals(
      "对外发送消息会影响当前本地会话以外的接收者。",
      localizeApprovalRationale("External message delivery affects recipients outside your local session.", isZh = true),
    )
    assertEquals(
      "External message delivery affects recipients outside your local session.",
      localizeApprovalRationale("External message delivery affects recipients outside your local session.", isZh = false),
    )
    assertEquals(
      "将向外部接收者或渠道发送内容。",
      localizeApprovalImpact("Sends content to an external recipient or channel.", isZh = true),
    )
    assertEquals(
      "Sends content to an external recipient or channel.",
      localizeApprovalImpact("Sends content to an external recipient or channel.", isZh = false),
    )
  }

  @Test
  fun localizesFileMcpCommandAndDeviceLocationApprovals() {
    assertEquals(
      "编辑工作区外的文件：/tmp/a.txt（另含 2 个）",
      localizeApprovalOperation("Edit file outside workspace: /tmp/a.txt (+2 more)", isZh = true),
    )
    assertEquals(
      "运行 MCP 工具：mcp__github__create_issue",
      localizeApprovalOperation("Run MCP tool: mcp__github__create_issue", isZh = true),
    )
    assertEquals(
      "执行高风险 MCP 工具：mcp__github__delete_repo",
      localizeApprovalOperation("Execute high-risk MCP tool: mcp__github__delete_repo", isZh = true),
    )
    assertEquals(
      "执行高风险外部操作：cloud:purge",
      localizeApprovalOperation("Execute high-risk external action: cloud:purge", isZh = true),
    )
    assertEquals(
      "单次使用设备位置",
      localizeApprovalOperation("Use device location once", isZh = true),
    )
    assertEquals(
      "强制推送会改写远程 Git 历史记录",
      localizeApprovalRationale("Force push rewrites remote Git history", isZh = true),
    )
    assertEquals(
      "将调用外部 MCP 服务工具。",
      localizeApprovalImpact("Calls an external MCP server tool.", isZh = true),
    )
    assertEquals(
      "填入已保存的双重验证码「GitHub」（alice@example.com）",
      localizeApprovalImpact("Fill saved 2FA code \"GitHub\" (alice@example.com)", isZh = true),
    )
    assertEquals(
      "⚠️ 高风险命令，请仔细核对后再批准\nrm -rf /tmp/foo",
      localizeApprovalTarget("⚠️ High-risk command — review carefully before approving\nrm -rf /tmp/foo", isZh = true),
    )
  }

  @Test
  fun localizesApprovalQuestionsAndRememberedGrantLabels() {
    assertEquals(
      "允许此次浏览器任务访问 example.com 吗？",
      localizeApprovalQuestion("Allow this browser task to visit example.com?", isZh = true),
    )
    assertEquals(
      "允许单次使用「iPhone」的精确位置来查找附近的 coffee shop 吗？",
      localizeApprovalQuestion("Allow using iPhone’s precise location to find nearby coffee shops? (One-time)", isZh = true),
    )
    assertEquals(
      "允许执行「通过 message 发送外部消息」吗？",
      localizeApprovalQuestion("Allow Send external message via message?", isZh = true),
    )
    assertEquals(
      "本会话允许向 telegram:12345 发送消息",
      localizeApprovalGrantLabel("Allow sending to telegram:12345 this session", isZh = true),
    )
    assertEquals(
      "在当前工作区允许执行：pnpm test",
      localizeApprovalGrantLabel("Allow pnpm test in the current workspace", isZh = true),
    )
    assertEquals(
      "本会话允许对 src/app.ts 执行编辑",
      localizeApprovalGrantLabel("Allow edit on src/app.ts this session", isZh = true),
    )
    assertEquals(
      "批准执行命令",
      localizeApprovalOperation("Approve command", isZh = true),
    )
    assertEquals(
      "批准文件变更",
      localizeApprovalOperation("Approve file changes", isZh = true),
    )
    assertEquals(
      "批准使用 bash",
      localizeApprovalOperation("Approve bash", isZh = true),
    )
    assertEquals(
      "回车提交「提交订单」",
      localizeApprovalImpact("Submit (Enter): \"提交订单\"", isZh = true),
    )
    assertEquals(
      "双击「确认」",
      localizeApprovalImpact("Double click: \"确认\"", isZh = true),
    )
  }
}
