import Foundation
import WebKit

struct ChatMcpAppApprovalPrompt: Equatable, Identifiable, Sendable {
    let id = UUID()
    let rpcID: String?
    let rpcNumericID: Int?
    let toolName: String
    let serverName: String
    let destructiveHint: Bool
    let errorMessage: String
    let argumentsJSON: Data
}

enum ChatMcpAppToolCallHTTPOutcome: Equatable, Sendable {
    case success(resultJSON: Data)
    case approvalRequired(serverName: String, toolName: String, destructiveHint: Bool, message: String)
    case failure(code: String?, message: String)
}

enum ChatMcpAppBridgeLogic {
    static let handlerName = "xopcMcpApp"
    static let protocolVersion = "2026-01-26"
    static let errorApprovalRequired = -32001
    static let errorInvalidParams = -32602
    static let errorMethodNotFound = -32601
    static let errorInternal = -32603

    static func themeVariables(isDark: Bool) -> [String: String] {
        if isDark {
            return [
                "--color-background-primary": "#1B1F27",
                "--color-background-secondary": "#14171C",
                "--color-text-primary": "#F3F4F6",
                "--color-text-secondary": "#94A3B8",
                "--color-border-primary": "#2B3240",
                "--color-accent-primary": "#4F7BFF",
                "--font-sans": "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif",
                "--font-mono": "ui-monospace, 'SF Mono', Menlo, monospace",
                "--border-radius-md": "0.5rem"
            ]
        }
        return [
            "--color-background-primary": "#FFFFFF",
            "--color-background-secondary": "#F2F4F7",
            "--color-text-primary": "#111827",
            "--color-text-secondary": "#475569",
            "--color-border-primary": "#DCE2EC",
            "--color-accent-primary": "#2F5EF6",
            "--font-sans": "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif",
            "--font-mono": "ui-monospace, 'SF Mono', Menlo, monospace",
            "--border-radius-md": "0.5rem"
        ]
    }

    static func shouldFallback(statusCode: Int, html: String?) -> Bool {
        guard (200 ..< 300).contains(statusCode) else { return true }
        guard let html else { return true }
        return html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func parseToolCallHTTPOutcome(statusCode: Int, data: Data) -> ChatMcpAppToolCallHTTPOutcome {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return .failure(code: nil, message: "Tool call failed")
        }
        if (200 ..< 300).contains(statusCode), object["ok"] as? Bool == true {
            let resultObj = object["result"] ?? ["content": []]
            let resultData = (try? JSONSerialization.data(withJSONObject: resultObj)) ?? Data("{\"content\":[]}".utf8)
            return .success(resultJSON: resultData)
        }
        let code = object["code"] as? String
        let message = (object["error"] as? String) ?? "Tool call failed"
        if statusCode == 403 && code == "APPROVAL_REQUIRED" {
            let serverName = (object["serverName"] as? String) ?? ""
            let toolName = (object["toolName"] as? String) ?? ""
            let destructive = (object["destructiveHint"] as? Bool) ?? false
            return .approvalRequired(serverName: serverName, toolName: toolName, destructiveHint: destructive, message: message)
        }
        return .failure(code: code, message: message)
    }

    static func buildContextRequestBody(method: String, params: [String: Any]) -> [String: Any]? {
        switch method {
        case "ui/update-model-context":
            let widgetState = (params["widgetState"] as? [String: Any])
                ?? (params["structuredContent"] as? [String: Any])
            let directText = nonEmptyString(params["summaryText"])
                ?? nonEmptyString(params["text"])
                ?? extractText(from: params["content"])
            let summaryText: String
            if let directText {
                summaryText = directText
            } else if let widgetState,
                      let data = try? JSONSerialization.data(withJSONObject: widgetState),
                      let serialized = String(data: data, encoding: .utf8)
            {
                summaryText = String(serialized.prefix(4000))
            } else {
                return nil
            }
            var body: [String: Any] = ["kind": "update_model_context", "summaryText": summaryText]
            if let widgetState {
                body["widgetState"] = widgetState
            }
            return body
        case "ui/message":
            guard let text = nonEmptyString(params["text"]) ?? extractText(from: params["content"]) else {
                return nil
            }
            var body: [String: Any] = ["kind": "follow_up_message", "text": text]
            if let widgetState = params["widgetState"] as? [String: Any] {
                body["widgetState"] = widgetState
            }
            return body
        default:
            return nil
        }
    }

    static func injectionScript(isDark: Bool) -> String {
        let mode = isDark ? "dark" : "light"
        let vars = themeVariables(isDark: isDark)
        let varsJSON = (try? String(data: JSONSerialization.data(withJSONObject: vars), encoding: .utf8)) ?? "{}"
        return """
        (() => {
          const applyTheme = (mode, variables) => {
            const root = document.documentElement;
            if (!root) return;
            root.style.colorScheme = mode;
            root.setAttribute('data-theme', mode);
            for (const [k, v] of Object.entries(variables || {})) {
              root.style.setProperty(k, String(v));
            }
          };
          applyTheme('\(mode)', \(varsJSON));
          const origPostMessage = window.postMessage.bind(window);
          window.postMessage = function(message, targetOrigin, transfer) {
            if (message && typeof message === 'object' && message.jsonrpc === '2.0' && typeof message.method === 'string') {
              try {
                window.webkit?.messageHandlers?.\(handlerName)?.postMessage(message);
                return;
              } catch (_) {}
            }
            return origPostMessage(message, targetOrigin, transfer);
          };
          window.__xopcMcpAppReceive = function(payload) {
            if (payload && payload.method === 'ui/notifications/host-context-changed' && payload.params) {
              const nextTheme = payload.params.theme || '\(mode)';
              const nextVars = payload.params.styles && payload.params.styles.variables;
              if (nextVars) applyTheme(nextTheme, nextVars);
            }
            window.dispatchEvent(new MessageEvent('message', { data: payload, origin: 'null', source: window }));
          };
          const notifyResize = () => {
            const h = Math.ceil(document.documentElement.getBoundingClientRect().height || document.body?.scrollHeight || 0);
            if (h > 0) {
              try { window.webkit?.messageHandlers?.\(handlerName)?.postMessage({ __xopcResize: Math.max(200, Math.min(960, h)) }); } catch (_) {}
            }
          };
          addEventListener('DOMContentLoaded', () => {
            applyTheme('\(mode)', \(varsJSON));
            notifyResize();
            if (typeof ResizeObserver !== 'undefined') new ResizeObserver(notifyResize).observe(document.documentElement);
          });
        })();
        """
    }

    private static func nonEmptyString(_ raw: Any?) -> String? {
        guard let str = raw as? String else { return nil }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func extractText(from content: Any?) -> String? {
        if let str = nonEmptyString(content) {
            return str
        }
        if let dict = content as? [String: Any], dict["type"] as? String == "text" {
            return nonEmptyString(dict["text"])
        }
        if let list = content as? [[String: Any]] {
            let parts = list.compactMap { item -> String? in
                guard item["type"] as? String == "text" else { return nil }
                return nonEmptyString(item["text"])
            }
            return parts.isEmpty ? nil : parts.joined(separator: "\n")
        }
        return nil
    }
}

@MainActor
@Observable
final class ChatMcpAppBridge {
    private(set) var html: String?
    private(set) var isLoading = true
    private(set) var useFallback = false
    private(set) var measuredHeight: CGFloat?
    var pendingApproval: ChatMcpAppApprovalPrompt?
    var requestedExpandedSheet = false

    weak var webView: WKWebView?
    private var initialToolInput: [String: Any]?
    private var initialToolResult: [String: Any]?
    private var isDarkMode = false
    private var localeCode = "zh"
    private let surface: ChatMcpAppSurface
    private let gateway: GatewayClient

    init(surface: ChatMcpAppSurface, configuration: GatewayConfiguration) {
        self.surface = surface
        gateway = GatewayClient(configuration: configuration)
    }

    func updateEnvironment(isDark: Bool, localeCode: String) {
        let changed = isDark != isDarkMode || localeCode != self.localeCode
        isDarkMode = isDark
        self.localeCode = localeCode
        guard changed, webView != nil else { return }
        sendNotification(
            method: "ui/notifications/host-context-changed",
            params: [
                "theme": isDark ? "dark" : "light",
                "locale": localeCode,
                "styles": ["variables": ChatMcpAppBridgeLogic.themeVariables(isDark: isDark)]
            ]
        )
    }

    func load(force: Bool = false) async {
        if html != nil && !force {
            isLoading = false
            return
        }
        isLoading = true
        useFallback = false
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            async let metaTask: Void = hydrateSurfaceMeta(encodedID: encodedID)
            let (statusCode, data) = try await gateway.requestHTTPStatus(
                path: "/api/mcp-apps/\(encodedID)/resource",
                accept: "text/html"
            )
            _ = await metaTask
            guard !Task.isCancelled else { return }
            let decoded = String(data: data, encoding: .utf8)
            if ChatMcpAppBridgeLogic.shouldFallback(statusCode: statusCode, html: decoded) {
                html = nil
                useFallback = true
            } else {
                html = decoded
                useFallback = false
            }
            isLoading = false
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            html = nil
            useFallback = true
            isLoading = false
        }
    }

    func markRenderFailure() {
        html = nil
        useFallback = true
        isLoading = false
    }

    func handleScriptMessage(_ rawBody: Any) {
        guard let body = rawBody as? [String: Any] else { return }
        if let resize = body["__xopcResize"] as? NSNumber {
            let value = CGFloat(resize.doubleValue)
            if value.isFinite, value > 0 {
                measuredHeight = min(960, max(200, value))
            }
            return
        }
        guard body["jsonrpc"] as? String == "2.0",
              let method = body["method"] as? String, !method.isEmpty
        else { return }
        let rpcID = body["id"]
        let params = (body["params"] as? [String: Any]) ?? [:]
        dispatchJSONRPC(id: rpcID, method: method, params: params)
    }

    func resolveApproval(approved: Bool) {
        guard let prompt = pendingApproval else { return }
        pendingApproval = nil
        let rpcID: Any? = prompt.rpcID ?? prompt.rpcNumericID
        guard approved else {
            if let rpcID {
                sendError(id: rpcID, code: ChatMcpAppBridgeLogic.errorApprovalRequired, message: "Approval required")
            }
            return
        }
        let args = (try? JSONSerialization.jsonObject(with: prompt.argumentsJSON) as? [String: Any]) ?? [:]
        Task {
            await performToolCall(id: rpcID, name: prompt.toolName, arguments: args, allowPrompt: false)
        }
    }

    private func dispatchJSONRPC(id: Any?, method: String, params: [String: Any]) {
        switch method {
        case "ui/initialize":
            handleInitialize(id: id)
        case "ui/notifications/initialized":
            break
        case "ui/size-changed", "ui/notifications/size-changed":
            handleSizeChanged(id: id, params: params)
        case "ui/request-display-mode":
            handleDisplayMode(id: id, params: params)
        case "tools/call":
            handleToolCall(id: id, params: params)
        case "ui/update-model-context", "ui/message":
            handleContextMethod(id: id, method: method, params: params)
        case "ui/open-link":
            handleOpenLink(id: id, params: params)
        default:
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorMethodNotFound, message: "Unsupported method") }
        }
    }
}

private extension ChatMcpAppBridge {
    func handleInitialize(id: Any?) {
        if let id {
            sendResult(id: id, result: [
                "protocolVersion": ChatMcpAppBridgeLogic.protocolVersion,
                "hostInfo": ["name": "xopc", "version": "1.0.0"],
                "hostCapabilities": [
                    "serverTools": [:],
                    "openLinks": [:],
                    "updateModelContext": ["text": [:]],
                    "message": ["text": [:]]
                ],
                "hostContext": [
                    "theme": isDarkMode ? "dark" : "light",
                    "locale": localeCode,
                    "displayMode": requestedExpandedSheet ? "modal" : "inline",
                    "availableDisplayModes": ["inline", "modal"],
                    "styles": ["variables": ChatMcpAppBridgeLogic.themeVariables(isDark: isDarkMode)]
                ]
            ])
        }
        if let input = initialToolInput {
            sendNotification(method: "ui/notifications/tool-input", params: ["arguments": input])
        }
        if let result = initialToolResult {
            sendNotification(method: "ui/notifications/tool-result", params: result)
        }
    }

    func handleSizeChanged(id: Any?, params: [String: Any]) {
        guard let rawHeight = params["height"] as? NSNumber else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid height") }
            return
        }
        let clamped = min(960, max(200, Int(round(rawHeight.doubleValue))))
        measuredHeight = CGFloat(clamped)
        if let id { sendResult(id: id, result: ["height": clamped]) }
    }

    func handleDisplayMode(id: Any?, params: [String: Any]) {
        let rawMode = (params["mode"] as? String) ?? ""
        let expanded = ["modal", "fullscreen", "sidepane", "pip"].contains(rawMode)
        guard expanded || rawMode == "inline" else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Unsupported display mode") }
            return
        }
        requestedExpandedSheet = expanded
        if let id { sendResult(id: id, result: ["mode": expanded ? "modal" : "inline"]) }
    }

    func handleToolCall(id: Any?, params: [String: Any]) {
        let toolName = (params["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let toolArgs = (params["arguments"] as? [String: Any]) ?? [:]
        guard !toolName.isEmpty else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Missing tool name") }
            return
        }
        Task { await performToolCall(id: id, name: toolName, arguments: toolArgs, allowPrompt: true) }
    }

    func handleContextMethod(id: Any?, method: String, params: [String: Any]) {
        guard let payload = ChatMcpAppBridgeLogic.buildContextRequestBody(method: method, params: params) else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid context payload") }
            return
        }
        Task { await performContextSync(id: id, payload: payload) }
    }

    func handleOpenLink(id: Any?, params: [String: Any]) {
        guard let raw = params["url"] as? String,
              let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme?.lowercased() == "https"
        else {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Only https URLs are permitted") }
            return
        }
        UIApplication.shared.open(url)
        if let id { sendResult(id: id, result: [:]) }
    }

    func performToolCall(id: Any?, name: String, arguments: [String: Any], allowPrompt: Bool) async {
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            let body = try JSONSerialization.data(withJSONObject: ["name": name, "arguments": arguments])
            let (statusCode, data) = try await gateway.requestHTTPStatus(
                path: "/api/mcp-apps/\(encodedID)/tools/call",
                method: "POST",
                body: body
            )
            switch ChatMcpAppBridgeLogic.parseToolCallHTTPOutcome(statusCode: statusCode, data: data) {
            case let .success(resultJSON):
                if let id, let resultObj = try? JSONSerialization.jsonObject(with: resultJSON) as? [String: Any] {
                    sendResult(id: id, result: resultObj)
                }
            case let .approvalRequired(serverName, toolName, destructiveHint, message):
                if allowPrompt {
                    let argsData = (try? JSONSerialization.data(withJSONObject: arguments)) ?? Data("{}".utf8)
                    pendingApproval = ChatMcpAppApprovalPrompt(
                        rpcID: id as? String,
                        rpcNumericID: (id as? NSNumber)?.intValue,
                        toolName: toolName.isEmpty ? name : toolName,
                        serverName: serverName.isEmpty ? surface.serverName : serverName,
                        destructiveHint: destructiveHint,
                        errorMessage: message,
                        argumentsJSON: argsData
                    )
                } else if let id {
                    sendError(id: id, code: ChatMcpAppBridgeLogic.errorApprovalRequired, message: message)
                }
            case let .failure(_, message):
                if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: message) }
            }
        } catch {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: error.localizedDescription) }
        }
    }

    func performContextSync(id: Any?, payload: [String: Any]) async {
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            let body = try JSONSerialization.data(withJSONObject: payload)
            let (statusCode, _) = try await gateway.requestHTTPStatus(
                path: "/api/mcp-apps/\(encodedID)/context",
                method: "POST",
                body: body
            )
            if (200 ..< 300).contains(statusCode) {
                if let id { sendResult(id: id, result: [:]) }
            } else if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: "Context update failed")
            }
        } catch {
            if let id { sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: error.localizedDescription) }
        }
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

    func sendResult(id: Any, result: [String: Any]) {
        postToWebView(["jsonrpc": "2.0", "id": id, "result": result])
    }

    func sendError(id: Any, code: Int, message: String) {
        postToWebView(["jsonrpc": "2.0", "id": id, "error": ["code": code, "message": message]])
    }

    func sendNotification(method: String, params: [String: Any]) {
        postToWebView(["jsonrpc": "2.0", "method": method, "params": params])
    }

    func postToWebView(_ payload: [String: Any]) {
        guard let webView,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return }
        webView.evaluateJavaScript("window.__xopcMcpAppReceive && window.__xopcMcpAppReceive(\(json));")
    }
}
