import Foundation
import OrderedJSON
import Testing
@testable import XopcMobile

struct RichUiPlaybookTests {
    @Test func a2uiSurfaceDecodesAndMergesMetadataAndLastSubmission() throws {
        let initialJSON = #"""
        {"operation":"created","presentation":{
          "kind":"a2ui_surface","surfaceId":"deploy-card-1","title":"部署配置确认",
          "preferredDisplayMode":"sidepane","status":"active","revision":1,
          "fallbackMarkdown":"部署到生产环境（50%）",
          "messagesV1":[{"version":"1.0","createSurface":{"surfaceId":"deploy-card-1","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"}}]
        }}
        """#
        let delivery = try JSONDecoder().decode(HistoryProductDelivery.self, from: Data(initialJSON.utf8))
        let surface = try #require(delivery.presentation?.a2uiSurface)
        #expect(surface.title == "部署配置确认")
        #expect(surface.preferredDisplayMode == "sidepane")
        #expect(surface.status == "active")

        let submitted = ChatA2uiSurface(
            surfaceId: "deploy-card-1",
            revision: 2,
            status: "submitted",
            lastSubmission: ChatA2uiSubmissionReceipt(
                actionId: "act-1",
                actionName: "confirm_rollout",
                sourceComponentId: "submit_btn",
                summaryText: "已确认发布到生产环境 50%",
                submittedAtMs: 1_765_000_000_000
            )
        )
        let merged = surface.merging(submitted)
        #expect(merged.title == "部署配置确认")
        #expect(merged.preferredDisplayMode == "sidepane")
        #expect(merged.status == "submitted")
        #expect(merged.messagesV1 == surface.messagesV1)
        #expect(merged.lastSubmission?.summaryText == "已确认发布到生产环境 50%")

        let superseded = ChatA2uiSurface(surfaceId: "deploy-card-1", revision: 3, status: "closed", closeReason: "superseded")
        let closedMerged = merged.merging(superseded)
        #expect(closedMerged.status == "closed")
        #expect(closedMerged.closeReason == "superseded")
        #expect(closedMerged.title == "部署配置确认")
    }

    @MainActor @Test func a2uiRendererHydratesV09SnapshotsAndActionResponses() throws {
        let config = GatewayConfiguration(baseURL: URL(string: "https://example.com")!, token: "secret-token")
        let renderer = ChatA2uiRenderer(id: "compare-1", configuration: config)
        let v09JSON = #"""
        {"ok":true,"surface":{
          "surfaceId":"compare-1","title":"方案对比","preferredDisplayMode":"modal",
          "status":"active","closeReason":null,"fallbackMarkdown":"对比 A 与 B",
          "lastSubmission":null,"revision":2,
          "messagesV09":[{"version":"v0.9","createSurface":{"surfaceId":"compare-1","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}]
        }}
        """#
        let snapshotResponse = try JSONDecoder().decode(ChatA2uiSnapshotResponse.self, from: Data(v09JSON.utf8))
        #expect(renderer.applySnapshot(snapshotResponse.surface))
        #expect(renderer.title == "方案对比")
        #expect(renderer.preferredDisplayMode == "modal")
        #expect(renderer.fallbackMarkdown == "对比 A 与 B")

        let actionJSON = #"""
        {"ok":true,"surfaceId":"compare-1","revision":3,"status":"submitted","closeReason":null,
         "lastSubmission":{"actionId":"act-99","actionName":"choose_plan_b","sourceComponentId":"btn-b","summaryText":"已选择方案 B","submittedAtMs":1765008900000}}
        """#
        let actionResp = try JSONDecoder().decode(ChatA2uiActionResponse.self, from: Data(actionJSON.utf8))
        renderer.applyActionResponse(actionResp)
        #expect(renderer.status == "submitted")
        #expect(renderer.lastSubmission?.summaryText == "已选择方案 B")
        #expect(!renderer.applySnapshot(snapshotResponse.surface))
        #expect(renderer.status == "submitted")
    }

    @Test func a2uiFormattingHandlesStatusBadgesCollapseModeAndReceiptTime() {
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "active", closeReason: nil) == nil)
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "submitted", closeReason: nil) == "rich_ui_status_submitted")
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "closed", closeReason: "superseded") == "rich_ui_status_superseded")
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "closed", closeReason: "agent_closed") == "rich_ui_status_closed")

        #expect(ChatA2uiFormatting.shouldCollapseInline(displayMode: "sidepane", status: "active"))
        #expect(ChatA2uiFormatting.shouldCollapseInline(displayMode: "modal", status: "active"))
        #expect(!ChatA2uiFormatting.shouldCollapseInline(displayMode: "inline", status: "active"))
        #expect(!ChatA2uiFormatting.shouldCollapseInline(displayMode: "sidepane", status: "submitted"))

        let utc = TimeZone(secondsFromGMT: 0)!
        #expect(ChatA2uiFormatting.formatReceiptTime(1_767_254_700_000, timeZone: utc) == "08:05")
    }

    @Test func chatPreviewDecodesBothKindsAndProjectsToTimeline() throws {
        let hashA = String(repeating: "a", count: 64)
        let hashB = String(repeating: "b", count: 64)
        let messagesJSON = #"""
        [{"id":"m-preview-1","role":"assistant","content":"","deliveries":[
          {"operation":"created","presentation":{"kind":"inline_preview",
            "reference":{"kind":"chat_preview","id":"preview-uuid-1","title":"预算计算器"},
            "sourceHash":"\#(hashA)","preferredHeight":420}},
          {"operation":"created","presentation":{"kind":"inline_chat_preview",
            "id":"preview-uuid-2","title":"倒计时小工具","sourceHash":"\#(hashB)","preferredHeight":360}}
        ]}]
        """#
        let wire = try JSONDecoder().decode([WireMessage].self, from: Data(messagesJSON.utf8))
        let timeline = AssistantState.timeline(from: wire)
        let previews = try #require(timeline.first?.chatPreviews)
        #expect(previews.count == 2)
        #expect(previews[0] == ChatPreviewSurface(id: "preview-uuid-1", title: "预算计算器", sourceHash: hashA, preferredHeight: 420))
        #expect(previews[1] == ChatPreviewSurface(id: "preview-uuid-2", title: "倒计时小工具", sourceHash: hashB, preferredHeight: 360))
    }

    @Test func chatPreviewHTMLBuilderAppliesCSPAndEscapesClosingTags() {
        let revision = ChatPreviewRevisionPayload(
            previewId: "preview-uuid-1",
            sourceHash: String(repeating: "c", count: 64),
            markup: "<div id='app'>Hello</div>",
            styles: "body{color:red}</style><script>alert(1)</script>",
            script: "console.log('</script>')"
        )
        let html = ChatPreviewHTMLBuilder.buildDocument(revision: revision, isDark: true)
        #expect(html.contains("Content-Security-Policy"))
        #expect(html.contains("connect-src 'none'"))
        #expect(html.contains("data-theme=\"dark\""))
        #expect(!html.contains("</style><script>alert(1)"))
        #expect(!html.contains("Authorization"))
        #expect(!html.contains("Bearer "))
    }
}

extension RichUiPlaybookTests {
    @Test func mcpAppSurfaceDecodesValidatesAndProjectsToTimeline() throws {
        let messagesJSON = #"""
        [{"id":"m-mcp-1","role":"assistant","content":"","deliveries":[
          {"operation":"created","presentation":{
            "kind":"mcp_app","surfaceId":"mcp-surf-1","serverName":"github","toolName":"inspect_pr",
            "resourceUri":"ui://github/pr-viewer","title":"代码变更审查","preferredHeight":500,
            "status":"active","fallbackMarkdown":"## PR #42\n- 3 files changed"
          }},
          {"operation":"created","presentation":{
            "kind":"mcp_app","surfaceId":"mcp-bad-uri","serverName":"evil","toolName":"run",
            "resourceUri":"https://evil.example/app","title":"Invalid URI","fallbackMarkdown":"Ignored"
          }}
        ]}]
        """#
        let wire = try JSONDecoder().decode([WireMessage].self, from: Data(messagesJSON.utf8))
        let timeline = AssistantState.timeline(from: wire)
        let apps = try #require(timeline.first?.mcpAppSurfaces)
        #expect(apps.count == 1)
        #expect(apps[0].surfaceId == "mcp-surf-1")
        #expect(apps[0].serverName == "github")
        #expect(apps[0].resourceUri == "ui://github/pr-viewer")
        #expect(apps[0].fallbackMarkdown == "## PR #42\n- 3 files changed")
    }

    @Test func mcpAppBridgeHandlesFallbackApprovalAndContextPayloads() throws {
        #expect(ChatMcpAppBridgeLogic.shouldFallback(statusCode: 502, html: "<html>err</html>"))
        #expect(ChatMcpAppBridgeLogic.shouldFallback(statusCode: 200, html: "   \n  "))
        #expect(ChatMcpAppBridgeLogic.shouldFallback(statusCode: 200, html: nil))
        #expect(!ChatMcpAppBridgeLogic.shouldFallback(statusCode: 200, html: "<div>ok</div>"))

        let approvalBody = Data(#"""
        {"ok":false,"code":"APPROVAL_REQUIRED","error":"Tool requires approval","serverName":"github","toolName":"merge_pr","destructiveHint":true}
        """#.utf8)
        let outcome = ChatMcpAppBridgeLogic.parseToolCallHTTPOutcome(statusCode: 403, data: approvalBody)
        #expect(outcome == .approvalRequired(
            serverName: "github", toolName: "merge_pr", destructiveHint: true, message: "Tool requires approval"
        ))

        let modelCtx = try #require(ChatMcpAppBridgeLogic.buildContextRequestBody(
            method: "ui/update-model-context",
            params: ["summaryText": "Selected branch main", "widgetState": ["branch": "main"]]
        ))
        #expect(modelCtx["kind"] as? String == "update_model_context")
        #expect(modelCtx["summaryText"] as? String == "Selected branch main")

        let followUp = try #require(ChatMcpAppBridgeLogic.buildContextRequestBody(
            method: "ui/message",
            params: ["content": [["type": "text", "text": "Please summarize the diff"]]]
        ))
        #expect(followUp["kind"] as? String == "follow_up_message")
        #expect(followUp["text"] as? String == "Please summarize the diff")
    }

    @Test func richUiLocalizationsExistInBothLanguagesWithoutTechnicalJargon() {
        let keys = [
            "rich_ui_card_default_title", "rich_ui_status_submitted", "rich_ui_status_superseded",
            "rich_ui_status_closed", "rich_ui_expand", "rich_ui_open_card_cta",
            "rich_ui_action_submit_failed", "rich_ui_preview_default_title", "rich_ui_preview_load_failed",
            "rich_ui_save_as_app", "rich_ui_saved_as_app", "rich_ui_save_as_app_failed",
            "rich_ui_app_default_title", "rich_ui_app_unavailable", "rich_ui_retry",
            "rich_ui_approval_title", "rich_ui_approval_cancel", "rich_ui_approval_confirm",
            "rich_ui_approval_message_standard", "rich_ui_approval_message_destructive"
        ]
        let forbiddenTerms = ["A2UI", "MCP", "JSON", "WebView"]
        for language in ["zh-Hans", "en"] {
            let locale = Locale(identifier: language)
            for key in keys {
                let value = AppLocalization.string(key, locale: locale)
                #expect(value != key, "Missing \(language) localization for \(key)")
                for term in forbiddenTerms {
                    #expect(!value.localizedCaseInsensitiveContains(term), "Technical jargon '\(term)' in \(language) key \(key): \(value)")
                }
            }
        }
    }
}
