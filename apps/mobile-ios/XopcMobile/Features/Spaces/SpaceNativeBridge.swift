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

    weak var webView: WKWebView?
    var onConnectivityChanged: ((Bool, Int) -> Void)?
    var onRequestApproval: ((SpacePendingApproval, @escaping @MainActor (Bool) -> Void) -> Void)?
    var onSharePayload: ((String) -> Void)?
    var onShowNotification: ((SpaceToastNotification) -> Void)?
    var onPickImage: ((String, @escaping @MainActor (SpacePickedImage?) -> Void) -> Void)?
    var onRuntimeError: ((String) -> Void)?

    private let recordsStore: SpaceOfflineRecordsStore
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
                Task { [weak self] in
                    await self?.refreshUiGrant()
                    self?.sendInit()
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
            return grant
        } catch {
            return cachedGrant
        }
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

    private func handleRequest(requestId: String, method: String, params: [String: Any]) async {
        switch method {
        case "theme.get", "connectivity.getState", "device.haptics", "ui.share":
            await handleEnvironmentRequest(requestId: requestId, method: method, params: params)
        case "records.list", "records.upsert", "records.delete":
            await handleRecordsRequest(requestId: requestId, method: method, params: params)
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
                let result = try await client.invokeLocalAppCapability(
                    extensionID: space.extensionId,
                    capabilityID: capabilityID,
                    manifestDigest: manifestDigest,
                    grantRevision: grantRevision,
                    callObject: callObject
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

    private func storagePrefix() -> String {
        "xopc.space.storage.\(accountScope).\(space.extensionId)."
    }

    private func storageKey(_ key: String) -> String {
        storagePrefix() + key
    }

    private func themePayload() -> [String: Any] {
        [
            "mode": isDarkMode ? "dark" : "light",
            "tokens": [
                "canvas": isDarkMode ? "#111214" : "#F7F7F5",
                "panel": isDarkMode ? "#1A1C20" : "#FFFFFF",
                "text": isDarkMode ? "#F4F4F5" : "#18181B",
                "muted": isDarkMode ? "#A1A1AA" : "#71717A",
                "accent": "#4B63D9",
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

    private func sendSuccess(requestId: String, result: Any) {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "response",
            "requestId": requestId,
            "result": result
        ])
    }

    private func sendError(requestId: String, code: Int, message: String) {
        dispatchHostMessage([
            "source": "xopc-host",
            "type": "response",
            "requestId": requestId,
            "error": ["code": code, "message": message]
        ])
    }

    private func dispatchHostMessage(_ payload: [String: Any]) {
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

    private func handleRecordsRequest(requestId: String, method: String, params: [String: Any]) async {
        switch method {
        case "records.list":
            guard let collection = params["collection"] as? String, !collection.isEmpty else {
                sendError(requestId: requestId, code: 4002, message: "collection is required")
                return
            }
            await handleRecordsList(requestId: requestId, collection: collection)

        case "records.upsert":
            guard let collection = params["collection"] as? String, !collection.isEmpty else {
                sendError(requestId: requestId, code: 4002, message: "collection is required")
                return
            }
            let recordId = params["recordId"] as? String
            let dataObj = params["data"] as? [String: Any] ?? [:]
            let rawJSON = (try? JSONSerialization.data(withJSONObject: dataObj, options: [.sortedKeys]))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            await handleRecordsUpsert(requestId: requestId, collection: collection, recordId: recordId, dataJSON: rawJSON)

        case "records.delete":
            guard let collection = params["collection"] as? String,
                  let recordId = params["recordId"] as? String,
                  !collection.isEmpty, !recordId.isEmpty
            else {
                sendError(requestId: requestId, code: 4002, message: "collection and recordId are required")
                return
            }
            await handleRecordsDelete(requestId: requestId, collection: collection, recordId: recordId)

        default:
            break
        }
    }

    private func handleStorageRequest(requestId: String, method: String, params: [String: Any]) throws {
        switch method {
        case "storage.get":
            let key = params["key"] as? String ?? ""
            let saved = UserDefaults.standard.string(forKey: storageKey(key))
            if let saved, let data = saved.data(using: .utf8),
               let parsed = try? JSONSerialization.jsonObject(with: data)
            {
                sendSuccess(requestId: requestId, result: parsed)
            } else {
                sendSuccess(requestId: requestId, result: NSNull())
            }

        case "storage.set":
            let key = params["key"] as? String ?? ""
            if let val = params["value"],
               JSONSerialization.isValidJSONObject(val),
               let encoded = try? JSONSerialization.data(withJSONObject: val),
               let str = String(data: encoded, encoding: .utf8)
            {
                UserDefaults.standard.set(str, forKey: storageKey(key))
            } else if let val = params["value"] {
                let wrapped = try JSONSerialization.data(withJSONObject: [val])
                if let str = String(data: wrapped, encoding: .utf8) {
                    UserDefaults.standard.set(str, forKey: storageKey(key))
                }
            }
            sendSuccess(requestId: requestId, result: NSNull())

        case "storage.remove":
            let key = params["key"] as? String ?? ""
            UserDefaults.standard.removeObject(forKey: storageKey(key))
            sendSuccess(requestId: requestId, result: NSNull())

        case "storage.keys":
            let prefix = storagePrefix()
            let keys = UserDefaults.standard.dictionaryRepresentation().keys
                .filter { $0.hasPrefix(prefix) }
                .map { String($0.dropFirst(prefix.count)) }
            sendSuccess(requestId: requestId, result: keys)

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

    private func handleRecordsList(requestId: String, collection: String) async {
        let client = GatewayClient(configuration: configuration)
        do {
            let remote = try await client.fetchSpaceRecords(appOrExtensionID: space.extensionId, collection: collection)
            await recordsStore.saveServerRecords(scope: accountScope, records: remote.records)
            markConnectivity(offline: false)
            let merged = await recordsStore.listRecords(scope: accountScope, extensionID: space.extensionId, collection: collection)
            sendSuccess(requestId: requestId, result: [
                "collection": collection,
                "records": merged.map { $0.dictionaryRepresentation() },
                "cursorMs": remote.cursorMs,
                "offline": false
            ])
        } catch {
            markConnectivity(offline: true)
            let cached = await recordsStore.listRecords(scope: accountScope, extensionID: space.extensionId, collection: collection)
            sendSuccess(requestId: requestId, result: [
                "collection": collection,
                "records": cached.map { $0.dictionaryRepresentation() },
                "cursorMs": Int64(Date().timeIntervalSince1970 * 1000),
                "offline": true
            ])
        }
    }

    private func handleRecordsUpsert(requestId: String, collection: String, recordId: String?, dataJSON: String) async {
        let optimistic = await recordsStore.enqueueUpsert(
            scope: accountScope,
            extensionID: space.extensionId,
            collection: collection,
            recordID: recordId,
            dataJSON: dataJSON
        )
        let syncedNow = await flushPendingMutations()
        sendSuccess(requestId: requestId, result: [
            "record": optimistic.dictionaryRepresentation(),
            "deduplicated": false,
            "queuedOffline": !syncedNow
        ])
    }

    private func handleRecordsDelete(requestId: String, collection: String, recordId: String) async {
        let deleted = await recordsStore.enqueueDelete(
            scope: accountScope,
            extensionID: space.extensionId,
            collection: collection,
            recordID: recordId
        )
        let syncedNow = await flushPendingMutations()
        sendSuccess(requestId: requestId, result: [
            "record": (deleted?.dictionaryRepresentation() as Any?) ?? NSNull(),
            "deduplicated": false,
            "queuedOffline": !syncedNow
        ])
    }

    @discardableResult
    func flushPendingMutations() async -> Bool {
        let pending = await recordsStore.pendingMutations(scope: accountScope, extensionID: space.extensionId)
        guard !pending.isEmpty else {
            onConnectivityChanged?(isOffline, 0)
            return true
        }
        let client = GatewayClient(configuration: configuration)
        do {
            let response = try await client.syncSpaceRecordMutations(
                appOrExtensionID: space.extensionId,
                mutations: pending
            )
            await recordsStore.applySyncResponse(scope: accountScope, extensionID: space.extensionId, response: response)
            markConnectivity(offline: false)
            let remaining = await recordsStore.pendingMutationCount(scope: accountScope, extensionID: space.extensionId)
            onConnectivityChanged?(false, remaining)
            return true
        } catch {
            markConnectivity(offline: true)
            onConnectivityChanged?(true, pending.count)
            return false
        }
    }

    private func markConnectivity(offline: Bool) {
        guard isOffline != offline else { return }
        isOffline = offline
        Task { [weak self] in
            guard let self else { return }
            let pending = await recordsStore.pendingMutationCount(scope: accountScope, extensionID: space.extensionId)
            onConnectivityChanged?(offline, pending)
            dispatchHostMessage([
                "source": "xopc-host",
                "type": "event",
                "event": "connectivity.changed",
                "data": ["state": offline ? "offline" : "online", "pendingMutations": pending]
            ])
        }
    }
}
