import Foundation
import UIKit
import WebKit

/// Bridges `@xopcai/extension-ui-sdk` requests from `WKWebView` to Gateway, native SQLite offline store,
/// native device helpers (`haptics`, `share`), and native approval BottomSheets.
@MainActor
final class SpaceNativeBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "xopcSpaceBridge"

    static let injectionScriptSource = """
    (() => {
      if (window.__XOPC_NATIVE_BRIDGE__) return;
      window.__XOPC_NATIVE_BRIDGE__ = {
        postMessage(payload) {
          try {
            window.webkit.messageHandlers.xopcSpaceBridge.postMessage(payload);
          } catch (err) {
            console.error('xopcSpaceBridge postMessage failed', err);
          }
        }
      };
      window.__XOPC_DISPATCH_HOST_MESSAGE__ = (msg) => {
        window.dispatchEvent(new CustomEvent('xopc-native-host-message', { detail: msg }));
      };
    })();
    """

    let space: SpaceSummary
    let configuration: GatewayConfiguration
    let accountScope: String
    let surface: String
    var tabBarInset: CGFloat
    var safeAreaTop: CGFloat
    var safeAreaBottom: CGFloat
    var isDarkMode: Bool
    var isOffline: Bool
    var accentPreset: String?

    weak var webView: WKWebView?
    var onConnectivityChanged: ((Bool, Int) -> Void)?
    var onRequestApproval: ((SpacePendingApproval, @escaping @MainActor (Bool) -> Void) -> Void)?
    var onSharePayload: ((String) -> Void)?
    var onShowNotification: ((SpaceToastNotification) -> Void)?
    var onPickImage: ((String, @escaping @MainActor (SpacePickedImage?) -> Void) -> Void)?
    var onRuntimeError: ((String) -> Void)?
    var onUserRecordInteraction: (() -> Void)?

    let recordsStore: SpaceOfflineRecordsStore
    private var cachedGrant: SpaceUiGrantDTO?

    init(
        space: SpaceSummary,
        configuration: GatewayConfiguration,
        accountScope: String,
        surface: String,
        tabBarInset: CGFloat,
        safeAreaTop: CGFloat,
        safeAreaBottom: CGFloat,
        isDarkMode: Bool,
        isOffline: Bool = false,
        recordsStore: SpaceOfflineRecordsStore = .shared
    ) {
        self.space = space
        self.configuration = configuration
        self.accountScope = accountScope
        self.surface = surface
        self.tabBarInset = tabBarInset
        self.safeAreaTop = safeAreaTop
        self.safeAreaBottom = safeAreaBottom
        self.isDarkMode = isDarkMode
        self.isOffline = isOffline
        self.recordsStore = recordsStore
        super.init()
        cachedGrant = Self.loadPersistedGrant(accountScope: accountScope, extensionID: space.extensionId)
    }

    private static func grantCacheKey(accountScope: String, extensionID: String) -> String {
        "xopc.space.grant.\(accountScope).\(extensionID)"
    }

    private static func loadPersistedGrant(accountScope: String, extensionID: String) -> SpaceUiGrantDTO? {
        guard let data = UserDefaults.standard.data(forKey: grantCacheKey(accountScope: accountScope, extensionID: extensionID)) else {
            return nil
        }
        return try? JSONDecoder().decode(SpaceUiGrantDTO.self, from: data)
    }

    private func persistGrant(_ grant: SpaceUiGrantDTO) {
        guard let encoded = try? JSONEncoder().encode(grant) else { return }
        UserDefaults.standard.set(
            encoded,
            forKey: Self.grantCacheKey(accountScope: accountScope, extensionID: space.extensionId)
        )
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName else { return }
        let rawPayload: [String: Any]? = if let str = message.body as? String, let data = str.data(using: .utf8) {
            try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        } else {
            message.body as? [String: Any]
        }
        guard let payload = rawPayload,
              payload["source"] as? String == "xopc-extension",
              let type = payload["type"] as? String
        else { return }

        if type == "event", let event = payload["event"] as? String {
            if event == "ui.connect" {
                let initialPermissions = effectivePermissions()
                sendInit()
                Task { [weak self] in
                    guard let self else { return }
                    await refreshUiGrant()
                    let refreshedPermissions = effectivePermissions()
                    if refreshedPermissions != initialPermissions {
                        pushPermissionsUpdate(refreshedPermissions)
                    }
                }
            }
            return
        }

        guard type == "request",
              let requestId = payload["requestId"] as? String,
              let method = payload["method"] as? String
        else { return }

        let params = payload["params"] as? [String: Any] ?? [:]
        Task { [weak self] in
            await self?.handleRequest(requestId: requestId, method: method, params: params)
        }
    }

    private func effectivePermissions() -> [String] {
        var permissions = ["theme", "storage"]
        if let grant = cachedGrant, grant.granted {
            for perm in grant.permissions where !permissions.contains(perm) {
                permissions.append(perm)
            }
        }
        return permissions
    }

    @discardableResult
    func refreshUiGrant() async -> SpaceUiGrantDTO? {
        do {
            let grant = try await GatewayClient(configuration: configuration).fetchSpaceUiGrant(extensionID: space.extensionId)
            cachedGrant = grant
            persistGrant(grant)
            return grant
        } catch {
            return cachedGrant
        }
    }

    private func pushPermissionsUpdate(_ permissions: [String]) {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "event",
            "event": "permissions.changed",
            "data": ["permissions": permissions]
        ])
    }

    func sendInit() {
        let initMsg: [String: Any] = [
            "source": "xopc-host",
            "type": "init",
            "extensionId": space.extensionId,
            "permissions": effectivePermissions(),
            "locale": Locale.preferredLanguages.first?.hasPrefix("zh") == true ? "zh" : "en",
            "theme": themePayload(),
            "environment": environmentPayload()
        ]
        dispatchHostMessage(initMsg)
    }

    func pushEnvironmentUpdate() {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "event",
            "event": "theme.changed",
            "data": themePayload()
        ])
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "event",
            "event": "environment.changed",
            "data": environmentPayload()
        ])
    }

    func pushRecordsDelta(collection: String, records: [SpaceRecordDTO]) {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "event",
            "event": "records.delta.\(collection)",
            "data": records.map { $0.dictionaryRepresentation() }
        ])
    }
}

extension SpaceNativeBridge {
    private func handleRequest(requestId: String, method: String, params: [String: Any]) async {
        switch method {
        case "theme.get", "connectivity.getState", "device.haptics", "ui.share":
            await handleEnvironmentRequest(requestId: requestId, method: method, params: params)
        case "records.list", "records.upsert", "records.delete", "records.review":
            await handleRecordsRequest(requestId: requestId, method: method, params: params)
        case "feeds.list", "feeds.syncNow",
             "recipes.list", "recipes.run", "recipes.listRuns",
             "decisions.list", "decisions.openReview",
             "context.getMemorySlice":
            await handleLivingSpaceRequest(requestId: requestId, method: method, params: params)
        case "storage.get", "storage.set", "storage.remove", "storage.keys":
            do {
                try handleStorageRequest(requestId: requestId, method: method, params: params)
            } catch {
                sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
            }
        case "ui.reviewPermissions", "automation.reviewProposal", "apps.reviewRequest":
            await handleApprovalRequest(requestId: requestId, method: method, params: params)
        case "capability.describe", "capability.call":
            await handleCapabilityRequest(requestId: requestId, method: method, params: params)
        case "ui.notification":
            handleNotificationRequest(requestId: requestId, params: params)
        case "media.pickImage":
            await handlePickImageRequest(requestId: requestId, params: params)
        default:
            sendError(requestId: requestId, code: 4003, message: "Unsupported method '\(method)' on iOS bridge")
        }
    }

    private func handleCapabilityRequest(requestId: String, method: String, params: [String: Any]) async {
        guard let capabilityID = (params["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !capabilityID.isEmpty
        else {
            sendError(requestId: requestId, code: 4002, message: "capability id is required")
            return
        }
        guard let grant = await refreshUiGrant(),
              grant.granted,
              let manifestDigest = grant.manifestDigest, !manifestDigest.isEmpty,
              let grantRevision = grant.grantRevision, !grantRevision.isEmpty
        else {
            sendError(requestId: requestId, code: 4001, message: "Local app capability access has not been granted")
            return
        }
        let client = GatewayClient(configuration: configuration)
        do {
            if method == "capability.describe" {
                let capabilities = try await client.fetchLocalAppCapabilities(
                    extensionID: space.extensionId,
                    manifestDigest: manifestDigest,
                    grantRevision: grantRevision
                )
                guard let descriptor = capabilities.first(where: {
                    ($0.foundationObject as? [String: Any])?["id"] as? String == capabilityID
                }) else {
                    sendError(requestId: requestId, code: 4001, message: "Capability is unavailable for this release")
                    return
                }
                sendSuccess(requestId: requestId, result: descriptor.foundationObject)
            } else {
                guard let callObject = params["call"] else {
                    sendError(requestId: requestId, code: 4002, message: "capability call payload is required")
                    return
                }
                let requestBody = try JSONSerialization.data(withJSONObject: [
                    "manifestDigest": manifestDigest,
                    "grantRevision": grantRevision,
                    "call": callObject
                ])
                let result = try await client.invokeLocalAppCapability(
                    extensionID: space.extensionId,
                    capabilityID: capabilityID,
                    body: requestBody
                )
                sendSuccess(requestId: requestId, result: result.foundationObject)
            }
        } catch {
            sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
        }
    }

    private func handleNotificationRequest(requestId: String, params: [String: Any]) {
        let title = (params["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !title.isEmpty {
            let type = (params["type"] as? String) ?? "info"
            let rawMessage = (params["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let message = rawMessage?.isEmpty == false ? rawMessage : nil
            if type == "success" {
                triggerHaptics(style: "success")
            } else if type == "error" {
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
            onShowNotification?(SpaceToastNotification(type: type, title: title, message: message))
        }
        sendSuccess(requestId: requestId, result: NSNull())
    }

    private func handlePickImageRequest(requestId: String, params: [String: Any]) async {
        guard let onPickImage else {
            sendSuccess(requestId: requestId, result: NSNull())
            return
        }
        let source = (params["source"] as? String) ?? "library"
        let picked: SpacePickedImage? = await withCheckedContinuation { continuation in
            onPickImage(source) { image in
                continuation.resume(returning: image)
            }
        }
        if let picked {
            sendSuccess(requestId: requestId, result: [
                "name": picked.name,
                "mimeType": picked.mimeType,
                "size": picked.size,
                "encoding": "base64",
                "content": picked.contentBase64
            ])
        } else {
            sendSuccess(requestId: requestId, result: NSNull())
        }
    }

    private func requestNativeApproval(
        kind: SpaceApprovalKind,
        title: String,
        summary: String,
        details: [String]
    ) async -> Bool {
        guard let onRequestApproval else { return false }
        return await withCheckedContinuation { continuation in
            let request = SpacePendingApproval(
                id: UUID(),
                kind: kind,
                title: title,
                summary: summary,
                details: details,
                extensionId: space.extensionId
            )
            onRequestApproval(request) { approved in
                continuation.resume(returning: approved)
            }
        }
    }

    private func triggerHaptics(style: String) {
        switch style {
        case "selection":
            UISelectionFeedbackGenerator().selectionChanged()
        case "success":
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "medium":
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        default:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    private func resolvedAccentHex() -> String {
        switch accentPreset ?? space.accentPreset {
        case "emerald": isDarkMode ? "#52C98A" : "#1D8053"
        case "clay": isDarkMode ? "#E59A6E" : "#C46332"
        case "slate": isDarkMode ? "#94A3B8" : "#475569"
        default: isDarkMode ? "#6F91FF" : "#2F5EF6"
        }
    }

    private func themePayload() -> [String: Any] {
        [
            "mode": isDarkMode ? "dark" : "light",
            "tokens": [
                "canvas": isDarkMode ? "#111214" : "#F7F7F5",
                "panel": isDarkMode ? "#1A1C20" : "#FFFFFF",
                "text": isDarkMode ? "#F4F4F5" : "#18181B",
                "muted": isDarkMode ? "#A1A1AA" : "#71717A",
                "accent": resolvedAccentHex(),
                "onAccent": "#FFFFFF"
            ]
        ]
    }

    private func environmentPayload() -> [String: Any] {
        [
            "platform": "ios",
            "surface": surface,
            "safeArea": ["top": Int(safeAreaTop), "bottom": Int(safeAreaBottom)],
            "tabBarInset": Int(tabBarInset),
            "connectivity": isOffline ? "offline" : "online"
        ]
    }

    func sendSuccess(requestId: String, result: Any) {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "response",
            "requestId": requestId,
            "result": result
        ])
    }

    func sendError(requestId: String, code: Int, message: String) {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "response",
            "requestId": requestId,
            "error": ["code": code, "message": message]
        ])
    }

    func dispatchHostMessage(_ payload: [String: Any]) {
        guard let webView,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return }
        webView.evaluateJavaScript("window.__XOPC_DISPATCH_HOST_MESSAGE__ && window.__XOPC_DISPATCH_HOST_MESSAGE__(\(json));")
    }
}

extension SpaceNativeBridge {
    private func handleEnvironmentRequest(requestId: String, method: String, params: [String: Any]) async {
        switch method {
        case "theme.get":
            sendSuccess(requestId: requestId, result: themePayload())

        case "connectivity.getState":
            let pending = await recordsStore.pendingMutationCount(scope: accountScope, extensionID: space.extensionId)
            sendSuccess(requestId: requestId, result: [
                "state": isOffline ? "offline" : "online",
                "pendingMutations": pending
            ])

        case "device.haptics":
            triggerHaptics(style: params["style"] as? String ?? "light")
            sendSuccess(requestId: requestId, result: NSNull())

        case "ui.share":
            let parts = [
                params["title"] as? String,
                params["text"] as? String,
                params["url"] as? String
            ].compactMap(\.self).filter { !$0.isEmpty }
            let combined = parts.joined(separator: "\n")
            if !combined.isEmpty {
                onSharePayload?(combined)
            }
            sendSuccess(requestId: requestId, result: NSNull())

        default:
            break
        }
    }

    private func handleApprovalRequest(requestId: String, method: String, params: [String: Any]) async {
        switch method {
        case "ui.reviewPermissions":
            let approved = await requestNativeApproval(
                kind: .permission,
                title: "应用权限确认",
                summary: "「\(space.name)」请求复核其数据与设备访问权限。",
                details: ["应用标识：\(space.extensionId)", "本地数据：仅读写当前应用记录与配置"]
            )
            sendSuccess(requestId: requestId, result: ["approved": approved])

        case "automation.reviewProposal":
            let proposalId = params["proposalId"] as? String ?? ""
            let approved = await requestNativeApproval(
                kind: .automationProposal,
                title: "审批应用自动化提案",
                summary: "「\(space.name)」提议创建或更新一条定时自动化任务。",
                details: ["提案编号：\(proposalId)", "仅在你批准后才会启用，并受主机预算上限约束。"]
            )
            sendSuccess(requestId: requestId, result: ["approved": approved])

        case "apps.reviewRequest":
            let reqId = params["requestId"] as? String ?? ""
            let approved = await requestNativeApproval(
                kind: .resourceRequest,
                title: "审批外部资源调用",
                summary: "「\(space.name)」请求调用已授权的外部连接器或文件导出。",
                details: ["请求编号：\(reqId)", "点击批准后将交由主机安全执行。"]
            )
            sendSuccess(requestId: requestId, result: ["approved": approved])

        default:
            break
        }
    }

    private func handleLivingSpaceRequest(requestId: String, method: String, params: [String: Any]) async {
        let client = GatewayClient(configuration: configuration)
        do {
            switch method {
            case "feeds.list":
                let res = try await client.fetchSpaceFeeds(appOrExtensionID: space.extensionId)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "feeds.syncNow":
                guard let feedID = (params["feedId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !feedID.isEmpty
                else {
                    sendError(requestId: requestId, code: 4002, message: "feedId is required")
                    return
                }
                let res = try await client.syncSpaceFeed(appOrExtensionID: space.extensionId, feedID: feedID)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "recipes.list":
                let res = try await client.fetchSpaceRecipes(appOrExtensionID: space.extensionId)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "recipes.run":
                guard let recipeID = (params["recipeId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !recipeID.isEmpty
                else {
                    sendError(requestId: requestId, code: 4002, message: "recipeId is required")
                    return
                }
                var payload: [String: Any] = [
                    "input": params["input"] as? [String: Any] ?? [:],
                    "triggerKind": (params["triggerKind"] as? String) ?? "manual"
                ]
                if let idempotencyKey = params["idempotencyKey"] as? String {
                    payload["idempotencyKey"] = idempotencyKey
                }
                let body = try JSONSerialization.data(withJSONObject: payload)
                let res = try await client.runSpaceRecipe(
                    appOrExtensionID: space.extensionId,
                    recipeID: recipeID,
                    body: body
                )
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "recipes.listRuns":
                let limit = params["limit"] as? Int
                let res = try await client.fetchSpaceRecipeRuns(appOrExtensionID: space.extensionId, limit: limit)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "decisions.list":
                let status = params["status"] as? String
                let res = try await client.fetchSpaceDecisionPacks(appOrExtensionID: space.extensionId, status: status)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "decisions.openReview":
                guard let packID = (params["packId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !packID.isEmpty
                else {
                    sendError(requestId: requestId, code: 4002, message: "packId is required")
                    return
                }
                let list = try await client.fetchSpaceDecisionPacks(appOrExtensionID: space.extensionId, status: "pending")
                let packs = (list.foundationObject as? [String: Any])?["packs"] as? [[String: Any]] ?? []
                guard let pack = packs.first(where: { ($0["id"] as? String) == packID }),
                      let digest = pack["digest"] as? String, !digest.isEmpty
                else {
                    sendError(requestId: requestId, code: 4004, message: "Pending decision pack not found")
                    return
                }
                let title = (pack["title"] as? String) ?? "审批决策包"
                let summary = (pack["summary"] as? String) ?? "「\(space.name)」准备执行一项带外部影响的动作。"
                let actionKind = (pack["actionKind"] as? String) ?? "external_action"
                let approved = await requestNativeApproval(
                    kind: .resourceRequest,
                    title: title,
                    summary: summary,
                    details: [
                        "决策包编号：\(packID)",
                        "动作类型：\(actionKind)",
                        "确认后将由宿主携带校验摘要安全执行。"
                    ]
                )
                let reviewBody = try JSONSerialization.data(withJSONObject: [
                    "decision": approved ? "approve" : "reject",
                    "expectedDigest": digest
                ])
                let reviewResult = try await client.reviewSpaceDecisionPack(
                    appOrExtensionID: space.extensionId,
                    packID: packID,
                    body: reviewBody
                )
                sendSuccess(requestId: requestId, result: reviewResult.foundationObject)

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
}
