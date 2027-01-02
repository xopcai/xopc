import Foundation
import OrderedJSON
import Testing
import WebKit
@testable import XopcMobile

private final class RichUiMockURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?
    private static let lock = NSLock()
    private nonisolated(unsafe) static var handlersByHost: [String: (URLRequest) throws -> (HTTPURLResponse, Data)] = [:]

    static func register(host: String, handler: @escaping (URLRequest) throws -> (HTTPURLResponse, Data)) {
        lock.lock()
        handlersByHost[host] = handler
        lock.unlock()
    }

    static func unregister(host: String) {
        lock.lock()
        handlersByHost.removeValue(forKey: host)
        lock.unlock()
    }

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        let host = request.url?.host ?? ""
        Self.lock.lock()
        let activeHandler = Self.handlersByHost[host] ?? Self.handler
        Self.lock.unlock()
        guard let activeHandler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try activeHandler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private func makeMockSession() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [RichUiMockURLProtocol.self]
    return URLSession(configuration: config)
}

private func readRequestBody(_ request: URLRequest) -> Data {
    if let body = request.httpBody {
        return body
    }
    guard let stream = request.httpBodyStream else { return Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count > 0 {
            data.append(buffer, count: count)
        } else {
            break
        }
    }
    return data
}

struct RichUiPlaybookTests {
    @Test func a2uiSurfaceDecodesAndMergesMonotonicallyWithoutStaleOverwrite() throws {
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

        let submitted = ChatA2uiSurface(
            surfaceId: "deploy-card-1",
            fallbackMarkdown: "最新确认摘要",
            revision: 3,
            status: "submitted",
            lastSubmission: ChatA2uiSubmissionReceipt(
                actionId: "act-1", actionName: "confirm_rollout", sourceComponentId: "submit_btn",
                summaryText: "已确认发布到生产环境 50%", submittedAtMs: 1_765_000_000_000
            )
        )
        let merged = surface.merging(submitted)
        #expect(merged.status == "submitted")
        #expect(merged.revision == 3)
        #expect(merged.messagesV1 == surface.messagesV1)
        #expect(merged.lastSubmission?.summaryText == "已确认发布到生产环境 50%")

        let staleIncoming = ChatA2uiSurface(
            surfaceId: "deploy-card-1", title: "旧标题", fallbackMarkdown: "旧摘要",
            messagesV1: [], revision: 1, status: "active"
        )
        let preserved = merged.merging(staleIncoming)
        #expect(preserved.revision == 3)
        #expect(preserved.status == "submitted")
        #expect(preserved.fallbackMarkdown == "最新确认摘要")
        #expect(preserved.messagesV1 == surface.messagesV1)

        #expect(!ChatA2uiSurface.isValidSurfaceID("."))
        #expect(!ChatA2uiSurface.isValidSurfaceID(".."))
    }

    @MainActor @Test func a2uiRendererUsesQueryItemsForV09Fallback() async throws {
        let host = "a2ui-\(UUID().uuidString.lowercased()).test"
        let baseURL = try #require(URL(string: "https://\(host)"))
        let config = GatewayConfiguration(baseURL: baseURL, token: "secret-token")
        var requestedURLs: [String] = []
        RichUiMockURLProtocol.register(host: host) { request in
            let url = try #require(request.url)
            requestedURLs.append(url.absoluteString)
            if url.path == "/api/ui-surfaces/compare-1", url.query == "version=v0.9" {
                let body = Data(#"""
                {"ok":true,"surface":{"surfaceId":"compare-1","title":"方案对比","preferredDisplayMode":"modal",
                 "status":"submitted","closeReason":null,"fallbackMarkdown":"对比 A 与 B","revision":3,
                 "lastSubmission":{"actionId":"act-9","actionName":"choose_b","sourceComponentId":"btn-b","summaryText":"已选方案 B","submittedAtMs":1765008900000},
                 "messagesV09":[{"version":"v0.9","createSurface":{"surfaceId":"compare-1","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}]}}
                """#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            let v1Body = Data(#"""
            {"ok":true,"surface":{"surfaceId":"compare-1","kind":"a2ui_surface","title":"方案对比","preferredDisplayMode":"modal",
             "status":"active","closeReason":null,"fallbackMarkdown":"对比 A 与 B","lastSubmission":null,"revision":1,
             "spec":[{"bad":true}]}}
            """#.utf8)
            return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, v1Body)
        }
        defer { RichUiMockURLProtocol.unregister(host: host) }

        let renderer = ChatA2uiRenderer(id: "compare-1", configuration: config, session: makeMockSession())
        await renderer.restore(ChatA2uiSurface(surfaceId: "compare-1", title: "方案对比", revision: 1, status: "active"))
        #expect(requestedURLs.contains("https://\(host)/api/ui-surfaces/compare-1?version=v0.9"))
        #expect(!requestedURLs.contains { $0.contains("%3F") })
        #expect(renderer.status == "submitted")
        #expect(renderer.lastSubmission?.summaryText == "已选方案 B")
    }

    @MainActor @Test func a2uiRendererReconciles409SurfaceLocked() async throws {
        let lockHost = "a2ui-lock-\(UUID().uuidString.lowercased()).test"
        let lockURL = try #require(URL(string: "https://\(lockHost)"))
        RichUiMockURLProtocol.register(host: lockHost) { request in
            let url = try #require(request.url)
            if request.httpMethod == "POST" {
                return (HTTPURLResponse(url: url, statusCode: 409, httpVersion: nil, headerFields: nil)!,
                        Data(#"{"ok":false,"code":"SURFACE_LOCKED","error":"Locked"}"#.utf8))
            }
            let snap = Data(#"""
            {"ok":true,"surface":{"surfaceId":"lock-1","kind":"a2ui_surface","title":"确认","status":"submitted",
             "closeReason":null,"fallbackMarkdown":"已确认","revision":2,
             "lastSubmission":{"actionId":"a1","actionName":"ok","sourceComponentId":"b1","summaryText":"已在其他设备提交","submittedAtMs":1765008900000}}}
            """#.utf8)
            return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, snap)
        }
        defer { RichUiMockURLProtocol.unregister(host: lockHost) }

        let lockRenderer = ChatA2uiRenderer(
            id: "lock-1",
            configuration: GatewayConfiguration(baseURL: lockURL, token: "t"),
            session: makeMockSession()
        )
        await lockRenderer.submitEncodedAction(Data(#"{"version":"1.0","action":{"surfaceId":"lock-1"}}"#.utf8))
        #expect(lockRenderer.status == "submitted")
        #expect(!lockRenderer.actionFailed)
        #expect(lockRenderer.lastSubmission?.summaryText == "已在其他设备提交")
    }

    @Test func a2uiFormattingHandlesStatusBadgesDimmingCollapseAndReceiptTime() throws {
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "active", closeReason: nil) == nil)
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "submitted", closeReason: nil) == "rich_ui_status_submitted")
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "closed", closeReason: "superseded") == "rich_ui_status_superseded")
        #expect(ChatA2uiFormatting.statusBadgeKey(status: "closed", closeReason: "agent_closed") == "rich_ui_status_closed")

        #expect(ChatA2uiFormatting.isInteractive(status: "active"))
        #expect(!ChatA2uiFormatting.isInteractive(status: "submitted"))
        #expect(!ChatA2uiFormatting.isInteractive(status: "closed"))
        #expect(ChatA2uiFormatting.surfaceContentOpacity(status: "active") == 1.0)
        #expect(ChatA2uiFormatting.surfaceContentOpacity(status: "submitted") < 1.0)
        #expect(ChatA2uiFormatting.surfaceContentOpacity(status: "closed") < 1.0)

        #expect(ChatA2uiFormatting.shouldCollapseInline(displayMode: "sidepane", status: "active"))
        #expect(ChatA2uiFormatting.shouldCollapseInline(displayMode: "modal", status: "active"))
        #expect(!ChatA2uiFormatting.shouldCollapseInline(displayMode: "inline", status: "active"))
        #expect(!ChatA2uiFormatting.shouldCollapseInline(displayMode: "sidepane", status: "submitted"))

        let utc = try #require(TimeZone(secondsFromGMT: 0))
        #expect(ChatA2uiFormatting.formatReceiptTime(1_767_254_700_000, timeZone: utc) == "08:05")
    }
}

extension RichUiPlaybookTests {
    @Test func chatPreviewAndMcpTimelineProjectionHasNoDuplicateProductChips() throws {
        let hashA = String(repeating: "a", count: 64)
        let hashB = String(repeating: "b", count: 64)
        let messagesJSON = #"""
        [{"id":"m-rich-1","role":"assistant","content":"","deliveries":[
          {"operation":"created","primary":{"kind":"chat_preview","id":"preview-1","title":"预算","capabilities":["open"]},
           "presentation":{"kind":"inline_preview","reference":{"kind":"chat_preview","id":"preview-1","title":"预算计算器"},"sourceHash":"\#(hashA)","preferredHeight":420}},
          {"operation":"updated","presentation":{"kind":"inline_chat_preview","id":"preview-1","title":"预算计算器 v2","sourceHash":"\#(hashB)","preferredHeight":360}},
          {"operation":"created","primary":{"kind":"mcp_app","id":"mcp-surf-1","title":"审查","capabilities":["open"]},
           "presentation":{"kind":"mcp_app","surfaceId":"mcp-surf-1","serverName":"github","toolName":"inspect_pr",
             "resourceUri":"ui://github/pr-viewer","title":"代码变更审查","preferredHeight":500,"status":"active","fallbackMarkdown":"## PR #42"}},
          {"operation":"created","presentation":{"kind":"mcp_app","surfaceId":"mcp-bad-uri","serverName":"evil","toolName":"run",
             "resourceUri":"https://evil.example/app","title":"Invalid URI","fallbackMarkdown":"Ignored"}}
        ]}]
        """#
        let wire = try JSONDecoder().decode([WireMessage].self, from: Data(messagesJSON.utf8))
        let timeline = AssistantState.timeline(from: wire)
        let message = try #require(timeline.first)
        #expect(message.productResults.isEmpty)
        #expect(message.taskReceipts.isEmpty)
        #expect(message.chatPreviews == [ChatPreviewSurface(id: "preview-1", title: "预算计算器 v2", sourceHash: hashB, preferredHeight: 360)])
        #expect(message.mcpAppSurfaces.count == 1)
        #expect(message.mcpAppSurfaces[0].surfaceId == "mcp-surf-1")
    }

    @MainActor @Test func chatPreviewLoaderAccepts201PromoteAndGuardsDoubleTap() async throws {
        let host = "preview-\(UUID().uuidString.lowercased()).test"
        let baseURL = try #require(URL(string: "https://\(host)"))
        let hash = String(repeating: "d", count: 64)
        var promoteCount = 0
        var lastPromoteKeys: Set<String> = []
        RichUiMockURLProtocol.register(host: host) { request in
            let url = try #require(request.url)
            if request.httpMethod == "GET", url.path == "/api/chat-previews/prev-1/revisions/\(hash)" {
                let body = Data(#"""
                {"revision":{"previewId":"prev-1","sourceHash":"\#(hash)","markup":"<div>ok</div>","styles":"body{}","script":"1+1","createdAt":1765000000000}}
                """#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            if request.httpMethod == "POST", url.path == "/api/chat-previews/prev-1/promote" {
                promoteCount += 1
                let json = try JSONSerialization.jsonObject(with: readRequestBody(request)) as? [String: Any]
                lastPromoteKeys = Set(json?.keys.map(\.self) ?? [])
                let body = Data(#"{"app":{"id":"local-app-1","title":"Budget"}}"#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 201, httpVersion: nil, headerFields: nil)!, body)
            }
            return (HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!, Data())
        }
        defer { RichUiMockURLProtocol.unregister(host: host) }

        let loader = ChatPreviewLoader(
            preview: ChatPreviewSurface(id: "prev-1", title: "Budget", sourceHash: hash),
            configuration: GatewayConfiguration(baseURL: baseURL, token: "tok"),
            session: makeMockSession()
        )
        await loader.load()
        #expect(loader.revision?.markup == "<div>ok</div>")
        #expect(loader.revision?.createdAt == 1_765_000_000_000)

        await loader.promote()
        await loader.promote()
        #expect(promoteCount == 1)
        #expect(lastPromoteKeys == ["sourceHash"])
        #expect(loader.promotedApp == ChatPreviewPromotedApp(id: "local-app-1", title: "Budget"))
    }

    @Test func chatPreviewHTMLBuilderAndWebViewPolicyEnforceSandbox() {
        let revision = ChatPreviewRevisionPayload(
            previewId: "preview-uuid-1", sourceHash: String(repeating: "c", count: 64),
            markup: "<div id='app'>Hello</div>",
            styles: "body{color:red}</style><script>alert(1)</script>",
            script: "console.log('</script>')"
        )
        let html = ChatPreviewHTMLBuilder.buildDocument(revision: revision, isDark: true)
        #expect(html.contains("Content-Security-Policy"))
        #expect(html.contains("html{max-width:100%;overflow-x:auto}"))
        #expect(html.contains("connect-src 'none'"))
        #expect(!html.contains("</style><script>alert(1)"))
        #expect(!html.contains("Authorization"))
        #expect(!html.contains("Bearer "))

        #expect(RichUiWebViewPolicy.shouldAllowNavigation(url: URL(string: "about:blank"), navigationType: .other, isMainFrame: true))
        #expect(!RichUiWebViewPolicy.shouldAllowNavigation(url: URL(string: "about:blank"), navigationType: .linkActivated, isMainFrame: true))
        #expect(!RichUiWebViewPolicy.shouldAllowNavigation(url: URL(string: "about:blank"), navigationType: .other, isMainFrame: false))
        #expect(!RichUiWebViewPolicy.shouldAllowNavigation(url: nil, navigationType: .other, isMainFrame: true))
        for blocked in ["https://example.com", "http://example.com", "file:///etc/passwd", "tel:123", "mailto:a@b.c", "javascript:alert(1)", "data:text/html,hi"] {
            #expect(!RichUiWebViewPolicy.shouldAllowNavigation(url: URL(string: blocked), navigationType: .other, isMainFrame: true))
        }
        #expect(RichUiWebViewPolicy.finitePositiveCGFloat(from: NSNumber(value: true)) == nil)
        #expect(RichUiWebViewPolicy.finitePositiveCGFloat(from: NSNumber(value: Double.infinity)) == nil)
        #expect(RichUiWebViewPolicy.finitePositiveCGFloat(from: NSNumber(value: Double.nan)) == nil)
        #expect(RichUiWebViewPolicy.finitePositiveCGFloat(from: NSNumber(value: 320)) == 320)
    }
}

extension RichUiPlaybookTests {
    @MainActor @Test func mcpAppBridgeReturns32001WithoutRetryOn403() async throws {
        let host = "mcp-tool-\(UUID().uuidString.lowercased()).test"
        let baseURL = try #require(URL(string: "https://\(host)"))
        var toolCallCount = 0
        var capturedToolKeys: Set<String> = []
        RichUiMockURLProtocol.register(host: host) { request in
            let url = try #require(request.url)
            toolCallCount += 1
            let json = try JSONSerialization.jsonObject(with: readRequestBody(request)) as? [String: Any]
            capturedToolKeys = Set(json?.keys.map(\.self) ?? [])
            let body = Data(#"""
            {"ok":false,"code":"APPROVAL_REQUIRED","error":"Needs approval","effect":{"kind":"open_permission_review"},
             "serverName":"github","toolName":"merge_pr","destructiveHint":true}
            """#.utf8)
            return (HTTPURLResponse(url: url, statusCode: 403, httpVersion: nil, headerFields: nil)!, body)
        }
        defer { RichUiMockURLProtocol.unregister(host: host) }

        let surface = ChatMcpAppSurface(
            surfaceId: "mcp-1", serverName: "github", toolName: "inspect_pr",
            resourceUri: "ui://github/pr-viewer", title: "PR 审查"
        )
        let bridge = ChatMcpAppBridge(
            surface: surface, configuration: GatewayConfiguration(baseURL: baseURL, token: "secret"),
            session: makeMockSession()
        )
        var outgoing: [[String: Any]] = []
        bridge.onOutgoingPayload = { outgoing.append($0) }

        await bridge.performToolCall(id: .string("req-1"), name: "merge_pr", arguments: ["pr": 42])
        #expect(toolCallCount == 1)
        #expect(capturedToolKeys == ["name", "arguments"])
        #expect(bridge.pendingApprovalNotice?.toolName == "merge_pr")
        #expect(bridge.pendingApprovalNotice?.destructiveHint == true)
        let errorPayload = try #require(outgoing.last?["error"] as? [String: Any])
        #expect(outgoing.last?["id"] as? String == "req-1")
        #expect(errorPayload["code"] as? Int == -32001)
        let errorData = try #require(errorPayload["data"] as? [String: Any])
        #expect(errorData["code"] as? String == "APPROVAL_REQUIRED")
    }

    @MainActor @Test func mcpAppBridgeEnforcesStrictContextPayloads() async throws {
        let host = "mcp-ctx-\(UUID().uuidString.lowercased()).test"
        let baseURL = try #require(URL(string: "https://\(host)"))
        var capturedContextKeys: Set<String> = []
        RichUiMockURLProtocol.register(host: host) { request in
            let url = try #require(request.url)
            let json = try JSONSerialization.jsonObject(with: readRequestBody(request)) as? [String: Any]
            capturedContextKeys = Set(json?.keys.map(\.self) ?? [])
            return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, Data(#"{"ok":true}"#.utf8))
        }
        defer { RichUiMockURLProtocol.unregister(host: host) }

        let surface = ChatMcpAppSurface(
            surfaceId: "mcp-1", serverName: "github", toolName: "inspect_pr",
            resourceUri: "ui://github/pr-viewer", title: "PR 审查"
        )
        let bridge = ChatMcpAppBridge(
            surface: surface, configuration: GatewayConfiguration(baseURL: baseURL, token: "secret"),
            session: makeMockSession()
        )
        var outgoing: [[String: Any]] = []
        bridge.onOutgoingPayload = { outgoing.append($0) }

        let ctxPayload = try #require(ChatMcpAppBridgeLogic.buildContextRequestBody(
            method: "ui/update-model-context",
            params: ["summaryText": String(repeating: "x", count: 5000), "widgetState": NSNull()]
        ))
        #expect(ctxPayload["widgetState"] == nil)
        #expect((ctxPayload["summaryText"] as? String)?.count == 4000)
        await bridge.performContextSync(id: .integer(7), payload: ctxPayload)
        #expect(capturedContextKeys == ["kind", "summaryText"])
        #expect(outgoing.last?["id"] as? Int64 == 7)
    }

    @Test func mcpAppBridgeParsesRpcIDsNotificationsLinksAndEscapesJS() throws {
        let stringRPC = try #require(ChatMcpAppBridgeLogic.parseIncomingRPC(["jsonrpc": "2.0", "id": "abc", "method": "ui/initialize"]))
        #expect(stringRPC.id == .string("abc"))
        let intRPC = try #require(ChatMcpAppBridgeLogic.parseIncomingRPC(["jsonrpc": "2.0", "id": NSNumber(value: 42), "method": "ui/initialize"]))
        #expect(intRPC.id == .integer(42))
        let notifRPC = try #require(ChatMcpAppBridgeLogic.parseIncomingRPC(["jsonrpc": "2.0", "method": "ui/notifications/initialized"]))
        #expect(notifRPC.id == nil)
        #expect(ChatMcpAppBridgeLogic.parseIncomingRPC(["jsonrpc": "2.0", "id": NSNull(), "method": "ui/initialize"]) == nil)
        #expect(ChatMcpAppBridgeLogic.parseIncomingRPC(["jsonrpc": "2.0", "id": NSNumber(value: true), "method": "ui/initialize"]) == nil)
        #expect(ChatMcpAppBridgeLogic.parseIncomingRPC(["jsonrpc": "2.0", "id": NSNumber(value: Double.nan), "method": "ui/initialize"]) == nil)

        #expect(ChatMcpAppBridgeLogic.safeExternalURL(from: "https://example.com/docs")?.absoluteString == "https://example.com/docs")
        #expect(ChatMcpAppBridgeLogic.safeExternalURL(from: "http://example.com") == nil)
        #expect(ChatMcpAppBridgeLogic.safeExternalURL(from: "https://user:pass@example.com") == nil)
        #expect(ChatMcpAppBridgeLogic.safeExternalURL(from: "javascript:alert(1)") == nil)

        let escaped = try #require(ChatMcpAppBridgeLogic.serializeJSONForJS(["text": "a\u{2028}b\u{2029}c"]))
        #expect(escaped.contains("\\u2028"))
        #expect(escaped.contains("\\u2029"))
        #expect(ChatMcpAppBridgeLogic.serializeJSONForJS(["bad": Double.nan]) == nil)

        let script = ChatMcpAppBridgeLogic.injectionScript(isDark: true)
        #expect(script.contains("JSON.parse(JSON.stringify(message))"))
        #expect(!script.contains("Bearer "))
    }

    @Test func richUiLocalizationsExistInBothLanguagesWithoutTechnicalJargon() {
        let keys = [
            "rich_ui_card_default_title", "rich_ui_status_submitted", "rich_ui_status_superseded",
            "rich_ui_status_closed", "rich_ui_expand", "rich_ui_open_card_cta",
            "rich_ui_action_submit_failed", "rich_ui_preview_default_title", "rich_ui_preview_load_failed",
            "rich_ui_save_as_app", "rich_ui_saved_as_app", "rich_ui_save_as_app_failed",
            "rich_ui_app_default_title", "rich_ui_app_unavailable", "rich_ui_retry",
            "rich_ui_approval_title", "rich_ui_approval_ok",
            "rich_ui_approval_message_standard", "rich_ui_approval_message_destructive"
        ]
        let forbiddenTerms = ["A2UI", "MCP", "JSON-RPC", "JSON", "WKWebView", "WebView", "fallbackMarkdown"]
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
