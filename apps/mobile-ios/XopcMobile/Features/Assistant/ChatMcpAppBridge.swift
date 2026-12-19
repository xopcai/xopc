import Foundation
import WebKit

private final class WeakMcpAppWebViewBox {
    weak var webView: WKWebView?
    init(_ webView: WKWebView) {
        self.webView = webView
    }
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
        if html != nil, !force {
            isLoading = false; return
        }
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
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid tool call payload", target: target)
            }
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
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: error.localizedDescription, target: target)
            }
        }
    }

    func performContextSync(id: ChatMcpAppRpcID?, payload: [String: Any], target: WKWebView? = nil) async {
        guard JSONSerialization.isValidJSONObject(payload),
              let body = try? JSONSerialization.data(withJSONObject: payload)
        else {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid context payload", target: target)
            }
            return
        }
        do {
            let encodedID = try gateway.pathSegment(surface.surfaceId)
            let (statusCode, _) = try await gateway.requestHTTPStatus(
                path: "/api/mcp-apps/\(encodedID)/context", method: "POST", body: body
            )
            guard !Task.isCancelled else { return }
            if (200 ..< 300).contains(statusCode) {
                if let id {
                    sendResult(id: id, result: [:], target: target)
                }
            } else if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: "Context update failed", target: target)
            }
        } catch is CancellationError {
            return
        } catch {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInternal, message: error.localizedDescription, target: target)
            }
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
        if let input = initialToolInput {
            sendNotification(method: "ui/notifications/tool-input", params: ["arguments": input], target: target)
        }
        if let result = initialToolResult {
            sendNotification(method: "ui/notifications/tool-result", params: result, target: target)
        }
    }

    func handleSizeChanged(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        guard let rawHeight = RichUiWebViewPolicy.finitePositiveCGFloat(from: params["height"]) else {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid height", target: target)
            }
            return
        }
        let clamped = Int(min(960.0, max(200.0, Double(rawHeight).rounded())))
        measuredHeight = CGFloat(clamped)
        if let id {
            sendResult(id: id, result: ["height": clamped], target: target)
        }
    }

    func handleDisplayMode(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        let rawMode = (params["mode"] as? String) ?? ""
        let expanded = ["modal", "fullscreen", "sidepane", "pip"].contains(rawMode)
        guard expanded || rawMode == "inline" else {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Unsupported display mode", target: target)
            }
            return
        }
        requestedExpandedSheet = expanded
        if let id {
            sendResult(id: id, result: ["mode": expanded ? "modal" : "inline"], target: target)
        }
    }

    func handleToolCall(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        let toolName = (params["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let toolArgs = (params["arguments"] as? [String: Any]) ?? [:]
        guard !toolName.isEmpty else {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Missing tool name", target: target)
            }
            return
        }
        Task { [weak self, weak target] in await self?.performToolCall(id: id, name: toolName, arguments: toolArgs, target: target) }
    }

    func handleContextMethod(id: ChatMcpAppRpcID?, method: String, params: [String: Any], target: WKWebView?) {
        guard let payload = ChatMcpAppBridgeLogic.buildContextRequestBody(method: method, params: params) else {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Invalid context payload", target: target)
            }
            return
        }
        Task { [weak self, weak target] in await self?.performContextSync(id: id, payload: payload, target: target) }
    }

    func handleOpenLink(id: ChatMcpAppRpcID?, params: [String: Any], target: WKWebView?) {
        guard let url = ChatMcpAppBridgeLogic.safeExternalURL(from: params["url"]) else {
            if let id {
                sendError(id: id, code: ChatMcpAppBridgeLogic.errorInvalidParams, message: "Only https URLs are permitted", target: target)
            }
            return
        }
        UIApplication.shared.open(url)
        if let id {
            sendResult(id: id, result: [:], target: target)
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
            if let structured = uiMeta["structuredContent"] {
                synthesized["structuredContent"] = structured
            }
            if let widgetState = uiMeta["widgetState"] {
                synthesized["_meta"] = ["widgetState": widgetState]
            }
            initialToolResult = synthesized
        }
    }

    func sendResult(id: ChatMcpAppRpcID, result: [String: Any], target: WKWebView?) {
        postToWebView(["jsonrpc": "2.0", "id": id.jsonValue, "result": result], target: target)
    }

    func sendError(id: ChatMcpAppRpcID, code: Int, message: String, data: [String: Any]? = nil, target: WKWebView?) {
        var errorObj: [String: Any] = ["code": code, "message": message]
        if let data {
            errorObj["data"] = data
        }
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
