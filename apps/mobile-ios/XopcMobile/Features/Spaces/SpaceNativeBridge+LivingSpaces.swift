import Foundation

enum SpaceExtensionNavigationValidator {
    private static let schemePattern = try? NSRegularExpression(pattern: "^[a-z][a-z0-9+.-]*:", options: [.caseInsensitive])
    private static let unsafePattern = try? NSRegularExpression(pattern: "[\\u{0000}-\\u{001F}\\u{007F}\\\\]")
    private static let encodedTraversalPattern = try? NSRegularExpression(pattern: "%2e|%2f|%5c", options: [.caseInsensitive])

    static func validate(extensionID: String, rawPath: String) -> String? {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return ""
        }
        let range = NSRange(trimmed.startIndex ..< trimmed.endIndex, in: trimmed)
        if schemePattern?.firstMatch(in: trimmed, range: range) != nil ||
            unsafePattern?.firstMatch(in: trimmed, range: range) != nil ||
            trimmed.hasPrefix("//") ||
            trimmed.contains("..")
        {
            return nil
        }
        let normalized = trimmed.hasPrefix("/") ? trimmed : "/\(trimmed)"
        let pathname = normalized.split(whereSeparator: { $0 == "?" || $0 == "#" }).first.map(String.init) ?? normalized
        let pathRange = NSRange(pathname.startIndex ..< pathname.endIndex, in: pathname)
        if encodedTraversalPattern?.firstMatch(in: pathname, range: pathRange) != nil {
            return nil
        }
        let encoded = extensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? extensionID
        let allowedPrefixes = [
            "/chat",
            "/notes",
            "/tasks",
            "/projects",
            "/extensions/\(extensionID)",
            "/extensions/\(encoded)",
            "/apps/\(extensionID)",
            "/apps/\(encoded)"
        ]
        let isAllowed = allowedPrefixes.contains { prefix in
            pathname == prefix || pathname.hasPrefix("\(prefix)/")
        }
        return isAllowed ? normalized : nil
    }
}

@MainActor
final class SpaceBusinessArrivalStore {
    static let shared = SpaceBusinessArrivalStore()

    private struct Entry {
        let accountScope: String
        let extensionID: String
        let recordID: String
        let expiresAt: Date
    }

    private var current: Entry?

    func record(accountScope: String, extensionID: String, recordID: String, now: Date = Date()) {
        current = Entry(
            accountScope: accountScope,
            extensionID: extensionID,
            recordID: recordID,
            expiresAt: now.addingTimeInterval(60)
        )
    }

    func consume(accountScope: String, extensionID: String, now: Date = Date()) -> String? {
        guard let entry = current else { return nil }
        if entry.expiresAt < now {
            current = nil
            return nil
        }
        guard entry.accountScope == accountScope, entry.extensionID == extensionID else {
            return nil
        }
        current = nil
        return entry.recordID
    }

    func clear() {
        current = nil
    }
}

extension SpaceNativeBridge {
    func handleLivingSpaceRequest(requestId: String, method: String, params: [String: Any]) async {
        let client = GatewayClient(configuration: configuration)
        do {
            switch method {
            case "context.getMemorySlice":
                let slices = (params["slices"] as? [String]) ?? []
                let res = try await client.fetchSpaceMemorySlices(appOrExtensionID: space.extensionId, slices: slices)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            default:
                sendError(requestId: requestId, code: 4003, message: "Unsupported Living Space method '\(method)'")
            }
        } catch {
            sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
        }
    }

    func handleNavigateRequest(requestId: String, params: [String: Any]) {
        let rawPath = (params["path"] as? String) ?? ""
        guard let validated = SpaceExtensionNavigationValidator.validate(extensionID: space.extensionId, rawPath: rawPath) else {
            sendError(requestId: requestId, code: 4002, message: "Navigation target is not allowed for extension")
            return
        }
        if !validated.isEmpty {
            onNavigatePath?(validated)
        }
        sendSuccess(requestId: requestId, result: NSNull())
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    func handleBusinessRequest(requestId: String, method: String, params: [String: Any]) async {
        if method == "business.arrival" {
            if let recordID = SpaceBusinessArrivalStore.shared.consume(accountScope: accountScope, extensionID: space.extensionId) {
                sendSuccess(requestId: requestId, result: ["recordId": recordID])
            } else {
                sendSuccess(requestId: requestId, result: NSNull())
            }
            return
        }

        let parsedVersion: Int? = {
            guard let raw = params["version"], !(raw is Bool), let num = raw as? NSNumber else { return nil }
            let value = num.doubleValue
            guard value > 0 else { return nil }
            return Int(exactly: value)
        }()
        guard let recordID = (params["recordId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !recordID.isEmpty,
              let version = parsedVersion,
              let target = (params["target"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              ["time_entries", "deliverables", "payments"].contains(target)
        else {
            sendError(requestId: requestId, code: 4002, message: "交接参数无效")
            return
        }

        guard let grant = await refreshUiGrant(),
              grant.granted,
              let manifestDigest = grant.manifestDigest, !manifestDigest.isEmpty,
              let grantRevision = grant.grantRevision, !grantRevision.isEmpty
        else {
            sendError(requestId: requestId, code: 4001, message: "应用授权不可用，请重新打开")
            return
        }

        var payload: [String: Any] = [
            "recordId": recordID,
            "version": version,
            "target": target
        ]
        if let work = params["work"] as? [String: Any] {
            payload["work"] = work
        }

        let client = GatewayClient(configuration: configuration)
        do {
            guard JSONSerialization.isValidJSONObject(payload) else {
                sendError(requestId: requestId, code: 4002, message: "交接参数无效")
                return
            }
            let previewBody = try JSONSerialization.data(withJSONObject: payload)
            let previewRaw = try await client.businessHandoff(
                extensionID: space.extensionId,
                manifestDigest: manifestDigest,
                grantRevision: grantRevision,
                body: previewBody
            )
            let previewObj = previewRaw.foundationObject as? [String: Any] ?? [:]
            let label = ((previewObj["label"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let summary = ((previewObj["summary"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let existing = (previewObj["existing"] as? Bool) ?? false
            let confirmation = ((previewObj["confirmation"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !label.isEmpty, !confirmation.isEmpty else {
                sendError(requestId: requestId, code: 4004, message: "交接预览响应无效，请重试")
                return
            }

            let approved = await requestNativeApproval(
                kind: .resourceRequest,
                title: existing ? "打开「\(label)」" : "确认交接到「\(label)」",
                summary: existing ? "已生成对应记录，打开「\(label)」查看？" : "确认在「\(label)」创建以下记录？",
                details: summary.isEmpty ? [] : [summary]
            )
            guard approved else {
                sendSuccess(requestId: requestId, result: ["cancelled": true])
                return
            }

            guard let refreshed = await refreshUiGrant(),
                  refreshed.granted,
                  refreshed.manifestDigest == manifestDigest,
                  refreshed.grantRevision == grantRevision
            else {
                sendError(requestId: requestId, code: 4001, message: "授权已变化，请重新打开")
                return
            }

            var confirmPayload = payload
            confirmPayload["confirmation"] = confirmation
            let confirmBody = try JSONSerialization.data(withJSONObject: confirmPayload)
            let resultRaw = try await client.businessHandoff(
                extensionID: space.extensionId,
                manifestDigest: manifestDigest,
                grantRevision: grantRevision,
                body: confirmBody
            )
            let resultObj = resultRaw.foundationObject as? [String: Any] ?? [:]
            if let targetExtID = resultObj["extensionId"] as? String, !targetExtID.isEmpty,
               let targetRecordID = resultObj["recordId"] as? String, !targetRecordID.isEmpty
            {
                SpaceBusinessArrivalStore.shared.record(
                    accountScope: accountScope,
                    extensionID: targetExtID,
                    recordID: targetRecordID
                )
                onOpenSpace?(targetExtID)
            }
            sendSuccess(requestId: requestId, result: ["opened": true])
        } catch {
            sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
        }
    }
}
