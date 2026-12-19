import Foundation
import WebKit

enum ChatMcpAppBridgeLogic {
    static let handlerName = "xopcMcpApp"
    static let protocolVersion = "2026-01-26"
    static let errorApprovalRequired = -32001
    static let errorInvalidParams = -32602
    static let errorMethodNotFound = -32601
    static let errorInternal = -32603
    static let maxContextTextLength = 4000

    static func themeVariables(isDark: Bool) -> [String: String] {
        [
            "--color-background-primary": isDark ? "#1B1F27" : "#FFFFFF",
            "--color-background-secondary": isDark ? "#14171C" : "#F2F4F7",
            "--color-text-primary": isDark ? "#F3F4F6" : "#111827",
            "--color-text-secondary": isDark ? "#94A3B8" : "#475569",
            "--color-border-primary": isDark ? "#2B3240" : "#DCE2EC",
            "--color-accent-primary": isDark ? "#4F7BFF" : "#2F5EF6",
            "--font-sans": "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif",
            "--font-mono": "ui-monospace, 'SF Mono', Menlo, monospace",
            "--border-radius-md": "0.5rem"
        ]
    }

    static func shouldFallback(statusCode: Int, html: String?) -> Bool {
        guard (200 ..< 300).contains(statusCode), let html else { return true }
        return html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func parseIncomingRPC(_ body: [String: Any]) -> ChatMcpAppIncomingRPC? {
        guard body["jsonrpc"] as? String == "2.0",
              let method = body["method"] as? String, !method.isEmpty
        else { return nil }
        let rpcID: ChatMcpAppRpcID?
        if let rawID = body["id"] {
            guard let parsedID = ChatMcpAppRpcID.parse(rawID) else { return nil }
            rpcID = parsedID
        } else {
            rpcID = nil
        }
        return ChatMcpAppIncomingRPC(id: rpcID, method: method, params: (body["params"] as? [String: Any]) ?? [:])
    }

    static func buildToolCallRequestBody(name: String, arguments: [String: Any]) -> Data? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let payload: [String: Any] = ["name": trimmed, "arguments": arguments]
        guard JSONSerialization.isValidJSONObject(payload) else { return nil }
        return try? JSONSerialization.data(withJSONObject: payload)
    }

    static func parseToolCallHTTPOutcome(statusCode: Int, data: Data) -> ChatMcpAppToolCallHTTPOutcome {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return .failure(code: nil, message: "Tool call failed")
        }
        if (200 ..< 300).contains(statusCode), object["ok"] as? Bool == true {
            let resultObj = object["result"] ?? ["content": []]
            let resultData = JSONSerialization.isValidJSONObject(resultObj)
                ? ((try? JSONSerialization.data(withJSONObject: resultObj)) ?? Data("{\"content\":[]}".utf8))
                : Data("{\"content\":[]}".utf8)
            return .success(resultJSON: resultData)
        }
        let code = object["code"] as? String
        let message = (object["error"] as? String) ?? "Tool call failed"
        if statusCode == 403 && code == "APPROVAL_REQUIRED" {
            return .approvalRequired(
                serverName: (object["serverName"] as? String) ?? "",
                toolName: (object["toolName"] as? String) ?? "",
                destructiveHint: (object["destructiveHint"] as? Bool) ?? false,
                message: message
            )
        }
        return .failure(code: code, message: message)
    }

    static func buildContextRequestBody(method: String, params: [String: Any]) -> [String: Any]? {
        switch method {
        case "ui/update-model-context":
            let rawWidgetState = (params["widgetState"] as? [String: Any]) ?? (params["structuredContent"] as? [String: Any])
            let widgetState = rawWidgetState.flatMap { JSONSerialization.isValidJSONObject($0) ? $0 : nil }
            let directText = nonEmptyString(params["summaryText"]) ?? nonEmptyString(params["text"]) ?? extractText(from: params["content"])
            let summaryText: String
            if let directText {
                summaryText = String(directText.prefix(maxContextTextLength))
            } else if let widgetState, let data = try? JSONSerialization.data(withJSONObject: widgetState),
                      let serialized = String(data: data, encoding: .utf8), !serialized.isEmpty
            {
                summaryText = String(serialized.prefix(maxContextTextLength))
            } else {
                return nil
            }
            var body: [String: Any] = ["kind": "update_model_context", "summaryText": summaryText]
            if let widgetState { body["widgetState"] = widgetState }
            return body
        case "ui/message":
            guard let text = nonEmptyString(params["text"]) ?? extractText(from: params["content"]) else { return nil }
            var body: [String: Any] = ["kind": "follow_up_message", "text": String(text.prefix(maxContextTextLength))]
            if let widgetState = params["widgetState"] as? [String: Any], JSONSerialization.isValidJSONObject(widgetState) {
                body["widgetState"] = widgetState
            }
            return body
        default:
            return nil
        }
    }

    static func safeExternalURL(from raw: Any?) -> URL? {
        guard let str = nonEmptyString(raw), !str.contains("\\"),
              str.rangeOfCharacter(from: .controlCharacters) == nil,
              let components = URLComponents(string: str),
              components.scheme?.lowercased() == "https",
              components.host?.isEmpty == false,
              components.user == nil, components.password == nil
        else { return nil }
        return components.url
    }

    static func serializeJSONForJS(_ payload: [String: Any]) -> String? {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return nil }
        return json
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    static func injectionScript(isDark: Bool) -> String {
        let mode = isDark ? "dark" : "light"
        let varsJSON = serializeJSONForJS(themeVariables(isDark: isDark)) ?? "{}"
        return """
        (() => {
          const applyTheme = (mode, vars) => {
            const root = document.documentElement; if (!root) return;
            root.style.colorScheme = mode; root.setAttribute('data-theme', mode);
            for (const [k, v] of Object.entries(vars || {})) root.style.setProperty(k, String(v));
          };
          applyTheme('\(mode)', \(varsJSON));
          const origPostMessage = window.postMessage.bind(window);
          window.postMessage = function(message, targetOrigin, transfer) {
            if (message && typeof message === 'object' && message.jsonrpc === '2.0' && typeof message.method === 'string') {
              try {
                const sanitized = JSON.parse(JSON.stringify(message));
                window.webkit?.messageHandlers?.\(handlerName)?.postMessage(sanitized);
                return;
              } catch (_) {}
            }
            return origPostMessage(message, targetOrigin, transfer);
          };
          window.__xopcMcpAppReceive = function(payload) {
            if (payload?.method === 'ui/notifications/host-context-changed' && payload.params?.styles?.variables) {
              applyTheme(payload.params.theme || '\(mode)', payload.params.styles.variables);
            }
            window.dispatchEvent(new MessageEvent('message', { data: payload, origin: 'null', source: window }));
          };
          const notifyResize = () => {
            const h = Math.ceil(document.documentElement?.getBoundingClientRect().height || document.body?.scrollHeight || 0);
            if (h > 0) { try { window.webkit?.messageHandlers?.\(handlerName)?.postMessage({ __xopcResize: Math.max(200, Math.min(960, h)) }); } catch (_) {} }
          };
          const onReady = () => {
            applyTheme('\(mode)', \(varsJSON)); notifyResize();
            if (typeof ResizeObserver !== 'undefined' && document.documentElement) new ResizeObserver(notifyResize).observe(document.documentElement);
          };
          if (document.readyState === 'loading') addEventListener('DOMContentLoaded', onReady); else onReady();
        })();
        """
    }

    private static func nonEmptyString(_ raw: Any?) -> String? {
        guard let str = raw as? String else { return nil }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func extractText(from content: Any?) -> String? {
        if let str = nonEmptyString(content) { return str }
        if let dict = content as? [String: Any], dict["type"] as? String == "text" { return nonEmptyString(dict["text"]) }
        if let list = content as? [Any] {
            let parts = list.compactMap { ($0 as? [String: Any]).flatMap { $0["type"] as? String == "text" ? nonEmptyString($0["text"]) : nil } }
            return parts.isEmpty ? nil : parts.joined(separator: "\n")
        }
        return nil
    }
}

private final class WeakMcpAppWebViewBox {
    weak var webView: WKWebView?
    init(_ webView: WKWebView) { self.webView = webView }
}

@MainActor
@Observable
final class ChatMcpAppBridge {
    private(set) var html: String?
    private(set) var isLoading = true
    private(set) var useFallback = false
    private(set) var measuredHeight: CGFloat?
    var pendingApprovalNotice: ChatMcpAppApprovalNotice?
    var requestedExpandedSheet = false

    @ObservationIgnored var onOutgoingPayload: (([String: Any]) -> Void)?
    @ObservationIgnored private var attachedWebViews: [WeakMcpAppWebViewBox] = []
    private var initialToolInput: [String: Any]?
    private var initialToolResult: [String: Any]?
    private var isDarkMode = false
    private var localeCode = "zh"
    let surface: ChatMcpAppSurface
    let configuration: GatewayConfiguration
    private let gateway: GatewayClient

    init(surface: ChatMcpAppSurface, configuration: GatewayConfiguration, session: URLSession = .shared) {
        self.surface = surface
        self.configuration = configuration
        gateway = GatewayClient(configuration: configuration, session: session)
    }

    func attachWebView(_ webView: WKWebView) {
        attachedWebViews.removeAll { $0.webView == nil || $0.webView === webView }
        attachedWebViews.append(WeakMcpAppWebViewBox(webView))
    }

    func detachWebView(_ webView: WKWebView) {
        attachedWebViews.removeAll { $0.webView == nil || $0.webView === webView }
    }

    func updateEnvironment(isDark: Bool, localeCode: String) {
        let changed = isDark != isDarkMode || localeCode != self.localeCode
        isDarkMode = isDark
        self.localeCode = localeCode
        guard changed else { return }
        broadcastNotification(
            method: "ui/notifications/host-context-changed",
            params: [
                "theme": isDark ? "dark" : "light",
                "locale": localeCode,
                "styles": ["variables": ChatMcpAppBridgeLogic.themeVariables(isDark: isDark)]
            ]
        )
    }

    func setDisplayMode(expanded: Bool) {
        let changed = requestedExpandedSheet != expanded
        requestedExpandedSheet = expanded
        guard changed else { return }
        broadcastNotification(method: "ui/notifications/host-context-changed", params: ["displayMode": expanded ? "modal" : "inline"])
    }

    func load(force: Bool = false) async {
        if html != nil && !force { isLoading = false; return }
        isLoading = true
        useFallback = false
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            async let metaTask: Void = hydrateSurfaceMeta(encodedID: encodedID)
            let (statusCode, data) = try await gateway.requestHTTPStatus(path: "/api/mcp-apps/\(encodedID)/resource", accept: "text/html")
            _ = await metaTask
            guard !Task.isCancelled else { return }
            let decoded = String(data: data, encoding: .utf8)
            if ChatMcpAppBridgeLogic.shouldFallback(statusCode: statusCode, html: decoded) {
                html = nil; useFallback = true
            } else {
                html = decoded; useFallback = false
            }
            isLoading = false
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            html = nil; useFallback = true; isLoading = false
        }
    }

    func markRenderFailure() {
        html = nil; useFallback = true; isLoading = false
    }

    func handleScriptMessage(_ rawBody: Any, from sourceWebView: WKWebView? = nil) {
        guard let body = rawBody as? [String: Any] else { return }
        if let value = RichUiWebViewPolicy.finitePositiveCGFloat(from: body["__xopcResize"]) {
            measuredHeight = min(960, max(200, value))
            return
        }
        guard let rpc = ChatMcpAppBridgeLogic.parseIncomingRPC(body) else { return }
        dispatchJSONRPC(rpc, target: sourceWebView)
    }

    func performToolCall(id: ChatMcpAppRpcID?, name: String, arguments: [String: Any], target: WKWebView? = nil) async {
        guard let body = ChatMcpAppBridgeLogic.buildToolCallRequestBody(name: name, arguments: arguments) else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid tool call payload", target: target) }
            return
        }
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            let (statusCode, data) = try await gateway.requestHTTPStatus(
                path: "/api/mcp-apps/\(encodedID)/tools/call", method: "POST", body: body
            )
            guard !Task.isCancelled else { return }
            handleToolCallOutcome(
                ChatMcpAppBridgeLogic.parseToolCallHTTPOutcome(statusCode: statusCode, data: data),
                id: id, requestedName: name, target: target
            )
        } catch is CancellationError {
            return
        } catch {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: error.localizedDescription, target: target) }
        }
    }

    func performContextSync(id: ChatMcpAppRpcID?, payload: [String: Any], target: WKWebView? = nil) async {
        guard JSONSerialization.isValidJSONObject(payload),
              let body = try? JSONSerialization.data(withJSONObject: payload)
        else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid context payload", target: target) }
            return
        }
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            let (statusCode, _) = try await gateway.requestHTTPStatus(
                path: "/api/mcp-apps/\(encodedID)/context", method: "POST", body: body
            )
            guard !Task.isCancelled else { return }
            if (200 ..< 300).contains(statusCode) {
                if let id { sendResult(id: id, result: [:], target: target) }
            } else if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: "Context update failed", target: target)
            }
        } catch is CancellationError {
            return
        } catch {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: error.localizedDescription, target: target) }
        }
    }
}

private extension ChatMcpAppBridge {
    func handleToolCallOutcome(_ outcome: ChatMcpAppToolCallHTTPOutcome, id: ChatMcpAppRpcID?, requestedName: String, target: WKWebView?) {
        switch outcome {
        case let .success(resultJSON):
            if let id, let resultObj = try? JSONSerialization.jsonObject(with: resultJSON) as? [String: Any] {
                sendResult(id: id, result: resultObj, target: target)
            }
        case let .approvalRequired(serverName, toolName, destructiveHint, message):
            pendingApprovalNotice = ChatMcpAppApprovalNotice(
                toolName: toolName.isEmpty ? requestedName : toolName,
                serverName: serverName.isEmpty ? surface.serverName : serverName,
                destructiveHint: destructiveHint,
                errorMessage: message
            )
            if let id {
                sendError(
                    id: id, code: ChatMcpAppBridgeLogic.errorApprovalRequired,
                    message: "Approval required", data: ["code": "APPROVAL_REQUIRED", "reason": message], target: target
                )
            }
        case let .failure(code, message):
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: message, data: code.map { ["code": $0] }, target: target)
            }
        }
    }

    func dispatchJSONRPC(_ rpc: ChatMcpAppIncomingRPC, target: WKWebView?) {
        switch rpc.method {
        case "ui/initialize": handleInitialize(id: rpc.id, target: target)
        case "ui/notifications/initialized": break
        case "ui/size-changed", "ui/notifications/size-changed": handleSizeChanged(id: rpc.id, params: rpc.params, target: target)
        case "ui/request-display-mode": handleDisplayMode(id: rpc.id, params: rpc.params, target: target)
        case "tools/call": handleToolCall(id: rpc.id, params: rpc.params, target: target)
        case "ui/update-model-context", "ui/message": handleContextMethod(id: rpc.id, method: rpc.method, params: rpc.params, target: target)
        case "ui/open-link": handleOpenLink(id: rpc.id, params: rpc.params, target: target)
        default:
            if let id = rpc.id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorMethodNotFound, message: "Unsupported method", target: target)
            }
        }
    }

    func handleInitialize(id: ChatMcpAppRpcID?, target: WKWebView?) {
        if let id {
            sendResult(id: id, result: [
                "protocolVersion": ChatMcpAppBridgeLogic.protocolVersion,
                "hostInfo": ["name": "xopc", "version": "1.0.0"],
                "hostCapabilities": [
                    "serverTools": [:], "openLinks": [:],
                    "updateModelContext": ["text": [:]], "message": ["text": [:]]
                ],
                "hostContext": [
                    "theme": isDarkMode ? "dark" : "light", "locale": localeCode,
                    "displayMode": requestedExpandedSheet ? "modal" : "inline",
                    "availableDisplayModes": ["inline", "modal"],
                    "styles": ["variables": ChatMcpAppBridgeLogic.themeVariables(isDark: isDarkMode)]
                ]
            ], target: target)
        }
        if let input = initialToolInput { sendNotification(method: "ui/notifications/tool-input", params: ["arguments": input], target: target) }
        if let result = initialToolResult { sendNotification(method: "ui/notifications/tool-result", params: result, target: target) }
    }

    func handleSizeChanged(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        guard let rawHeight = RichUiWebViewPolicy.finitePositiveCGFloat(from: params["height"]) else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid height", target: target) }
            return
        }
        let clamped = Int(min(960.0, max(200.0, Double(rawHeight).rounded())))
        measuredHeight = CGFloat(clamped)
        if let id { sendResult(id: id, result: ["height": clamped], target: target) }
    }

    func handleDisplayMode(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        let rawMode = (params["mode"] as? String) ?? ""
        let expanded = ["modal", "fullscreen", "sidepane", "pip"].contains(rawMode)
        guard expanded || rawMode == "inline" else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Unsupported display mode", target: target) }
            return
        }
        requestedExpandedSheet = expanded
        if let id { sendResult(id: id, result: ["mode": expanded ? "modal" : "inline"], target: target) }
    }

    func handleToolCall(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        let toolName = (params["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let toolArgs = (params["arguments"] as? [String: Any]) ?? [:]
        guard !toolName.isEmpty else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Missing tool name", target: target) }
            return
        }
        Task { [weak self, weak target] in await self?.performToolCall(id: id, name: toolName, arguments: toolArgs, target: target) }
    }

    func handleContextMethod(id: ChatMcpAppRpcID?, method: String, params: [String: Any], target: WKWebView?) {
        guard let payload = ChatMcpAppBridgeLogic.buildContextRequestBody(method: method, params: params) else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid context payload", target: target) }
            return
        }
        Task { [weak self, weak target] in await self?.performContextSync(id: id, payload: payload, target: target) }
    }

    func handleOpenLink(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        guard let url = ChatMcpAppBridgeLogic.safeExternalURL(from: params["url"]) else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Only https URLs are permitted", target: target) }
            return
        }
        UIApplication.shared.open(url)
        if let id { sendResult(id: id, result: [:], target: target) }
    }

    func hydrateSurfaceMeta(encodedID: String) async {
        guard let (statusCode, data) = try? await gateway.requestHTTPStatus(path: "/api/ui-surfaces/\(encodedID)"),
              (200 ..< 300).contains(statusCode),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let surfaceObj = root["surface"] as? [String: Any],
              let uiMeta = surfaceObj["uiMeta"] as? [String: Any]
        else { return }
        initialToolInput = (uiMeta["toolInput"] as? [String: Any]) ?? (uiMeta["initialToolInput"] as? [String: Any])
        if let result = uiMeta["toolResult"] as? [String: Any] {
            initialToolResult = result
        } else if uiMeta["structuredContent"] != nil || uiMeta["widgetState"] != nil {
            var synthesized: [String: Any] = [:]
            if let structured = uiMeta["structuredContent"] { synthesized["structuredContent"] = structured }
            if let widgetState = uiMeta["widgetState"] { synthesized["_meta"] = ["widgetState": widgetState] }
            initialToolResult = synthesized
        }
    }

    func sendResult(id: ChatMcpAppRpcID, result: [String: Any], target: WKWebView?) {
        postToWebView(["jsonrpc": "2.0", "id": id.jsonValue, "result": result], target: target)
    }

    func sendError(id: ChatMcpAppRpcID, code: Int, message: String, data: [String: Any]? = nil, target: WKWebView?) {
        var errorObj: [String: Any] = ["code": code, "message": message]
        if let data { errorObj["data"] = data }
        postToWebView(["jsonrpc": "2.0", "id": id.jsonValue, "error": errorObj], target: target)
    }

    func sendNotification(method: String, params: [String: Any], target: WKWebView?) {
        postToWebView(["jsonrpc": "2.0", "method": method, "params": params], target: target)
    }

    func broadcastNotification(method: String, params: [String: Any]) {
        let payload: [String: Any] = ["jsonrpc": "2.0", "method": method, "params": params]
        onOutgoingPayload?(payload)
        attachedWebViews.removeAll { $0.webView == nil }
        guard let json = ChatMcpAppBridgeLogic.serializeJSONForJS(payload) else { return }
        for box in attachedWebViews {
            box.webView?.evaluateJavaScript("window.__xopcMcpAppReceive && window.__xopcMcpAppReceive(\(json));")
        }
    }

    func postToWebView(_ payload: [String: Any], target: WKWebView?) {
        onOutgoingPayload?(payload)
        attachedWebViews.removeAll { $0.webView == nil }
        guard let webView = target ?? attachedWebViews.last?.webView,
              let json = ChatMcpAppBridgeLogic.serializeJSONForJS(payload)
        else { return }
        webView.evaluateJavaScript("window.__xopcMcpAppReceive && window.__xopcMcpAppReceive(\(json));")
    }
}
