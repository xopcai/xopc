import Foundation
import Testing
@testable import XopcMobile

struct AppLocalizationTests {
    @Test func assistantDynamicTitlesResolveInEnglish() {
        let english = Locale(identifier: "en")

        #expect(AppLocalization.resolve(RealtimeVoiceMode.natural.title, locale: english) == "Live Voice")
        #expect(AppLocalization.resolve(RealtimeVoiceMode.assistant.title, locale: english) == "Voice Assistant")
        #expect(AppLocalization.resolve(ContextReferenceKind.note.title, locale: english) == "Notes")
        #expect(AppLocalization.resolve(ContextReferenceKind.task.title, locale: english) == "Tasks")
        #expect(AppLocalization.resolve(ContextReferenceKind.file.title, locale: english) == "Files")
    }

    @Test func gatewayTaskAndProjectStatesHaveBothLanguageResources() {
        let gatewayValues = ["done", "cancelled", "wont_do", "duplicate", "critical", "waiting", "verifying", "blocked",
                             "project_status_active", "project_status_planned", "project_status_paused",
                             "project_status_completed", "project_status_cancelled", "project_status_archived"]
        for language in ["zh-Hans", "en"] {
            for value in gatewayValues {
                #expect(AppLocalization.string(value, locale: Locale(identifier: language)) != value,
                        "Missing \(language) resource for \(value)")
            }
        }
    }

    @Test func approvalPayloadsLocalizeInChineseAndPreserveEnglish() {
        #expect(ClarificationApprovalLocalizer.operation("Send external message via send_media", isZh: true) == "通过 send_media 发送外部消息")
        #expect(ClarificationApprovalLocalizer.operation("Send external message via send_media", isZh: false) == "Send external message via send_media")
        #expect(ClarificationApprovalLocalizer.rationale("External message delivery affects recipients outside your local session.", isZh: true) == "对外发送消息会影响当前本地会话以外的接收者。")
        #expect(ClarificationApprovalLocalizer.rationale("External message delivery affects recipients outside your local session.", isZh: false) == "External message delivery affects recipients outside your local session.")
        #expect(ClarificationApprovalLocalizer.impact("Sends content to an external recipient or channel.", isZh: true) == "将向外部接收者或渠道发送内容。")
        #expect(ClarificationApprovalLocalizer.impact("Sends content to an external recipient or channel.", isZh: false) == "Sends content to an external recipient or channel.")

        #expect(ClarificationApprovalLocalizer.operation("Edit file outside workspace: /tmp/a.txt (+2 more)", isZh: true) == "编辑工作区外的文件：/tmp/a.txt（另含 2 个）")
        #expect(ClarificationApprovalLocalizer.operation("Run MCP tool: mcp__github__create_issue", isZh: true) == "运行 MCP 工具：mcp__github__create_issue")
        #expect(ClarificationApprovalLocalizer.rationale("Force push rewrites remote Git history", isZh: true) == "强制推送会改写远程 Git 历史记录")
        #expect(ClarificationApprovalLocalizer.impact("Fill saved 2FA code \"GitHub\" (alice@example.com)", isZh: true) == "填入已保存的双重验证码「GitHub」（alice@example.com）")
        #expect(ClarificationApprovalLocalizer.question("Allow this browser task to visit example.com?", isZh: true) == "允许此次浏览器任务访问 example.com 吗？")
        #expect(ClarificationApprovalLocalizer.question("Allow using iPhone’s precise location to find nearby coffee shops? (One-time)", isZh: true) == "允许单次使用「iPhone」的精确位置来查找附近的 coffee shop 吗？")
        #expect(ClarificationApprovalLocalizer.grantLabel("Allow sending to telegram:12345 this session", isZh: true) == "本会话允许向 telegram:12345 发送消息")
        #expect(ClarificationApprovalLocalizer.grantLabel("Allow pnpm test in the current workspace", isZh: true) == "在当前工作区允许执行：pnpm test")
        #expect(ClarificationApprovalLocalizer.grantLabel("Allow edit on src/app.ts this session", isZh: true) == "本会话允许对 src/app.ts 执行编辑")
        #expect(ClarificationApprovalLocalizer.operation("Approve command", isZh: true) == "批准执行命令")
        #expect(ClarificationApprovalLocalizer.operation("Approve file changes", isZh: true) == "批准文件变更")
        #expect(ClarificationApprovalLocalizer.operation("Approve bash", isZh: true) == "批准使用 bash")
        #expect(ClarificationApprovalLocalizer.impact("Submit (Enter): \"提交订单\"", isZh: true) == "回车提交「提交订单」")
        #expect(ClarificationApprovalLocalizer.impact("Double click: \"确认\"", isZh: true) == "双击「确认」")
    }
}
