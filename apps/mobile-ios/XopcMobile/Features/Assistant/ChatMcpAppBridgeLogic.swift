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
        if statusCode == 403, code == "APPROVAL_REQUIRED" {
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
            if let widgetState {
                body["widgetState"] = widgetState
            }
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
        if let str = nonEmptyString(content) {
            return str
        }
        if let dict = content as? [String: Any], dict["type"] as? String == "text" {
            return nonEmptyString(dict["text"])
        }
        if let list = content as? [Any] {
            let parts = list.compactMap { ($0 as? [String: Any]).flatMap { $0["type"] as? String == "text" ? nonEmptyString($0["text"]) : nil } }
            return parts.isEmpty ? nil : parts.joined(separator: "\n")
        }
        return nil
    }
}
