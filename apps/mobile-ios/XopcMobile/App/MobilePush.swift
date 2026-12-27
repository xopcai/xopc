import OSLog
import SwiftUI
import UIKit
import UserNotifications

private let mobilePushLog = Logger(subsystem: "ai.xopc.xopc", category: "MobilePush")

struct MobilePushClick: Decodable {
    let gatewayId: String
    let eventId: String

    static func decode(_ encoded: String) -> Self? {
        guard encoded.utf8.count <= 6000 else { return nil }
        let base64 = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - base64.count % 4) % 4)
        guard let bytes = Data(base64Encoded: base64 + padding),
              let click = try? JSONDecoder().decode(Self.self, from: bytes),
              validID(click.gatewayId), validID(click.eventId) else { return nil }
        return click
    }

    static func validID(_ value: String) -> Bool {
        value.range(of: #"^[A-Za-z0-9_.:-]{1,160}$"#, options: .regularExpression) != nil
    }
}

struct MobilePushTarget: Decodable, Equatable, Sendable {
    let kind: String
    let taskId: String?
    let runId: String?
    let conversationId: String?
    let browserWaitId: String?

    init(kind: String, taskId: String? = nil, runId: String? = nil, conversationId: String? = nil, browserWaitId: String? = nil) {
        self.kind = kind
        self.taskId = taskId
        self.runId = runId
        self.conversationId = conversationId
        self.browserWaitId = browserWaitId
    }

    var isBrowserTakeover: Bool {
        kind == "browser_takeover"
            || ((kind == "chat" || kind == "task")
                && browserWaitId.map(MobilePushClick.validID) == true
                && conversationId.map(MobilePushClick.validID) == true)
    }
}

struct BrowserTakeoverAckInfo: Decodable, Equatable, Sendable {
    let state: String
    let waitId: String?
    let conversationId: String?
    let browserSessionId: String?
    let category: String?
    let url: String?
    let title: String?
    let reason: String?
}

struct MobilePushAckResult: Equatable, Sendable {
    let target: MobilePushTarget?
    let browserTakeover: BrowserTakeoverAckInfo?
}

private struct MobilePushRegistration: Encodable {
    let platform = "ios"
    let permissions = "granted"
    let pushToken: String
    let locale: String
    let environment: String
}

private struct MobilePushResponse: Decodable {
    let ok: Bool
    let gatewayId: String?
    let target: MobilePushTarget?
    let browserTakeover: BrowserTakeoverAckInfo?
}

@MainActor @Observable final class MobilePush {
    static let shared = MobilePush()
    private static let clicksKey = "push.pendingClicks"
    private let defaults = UserDefaults.standard
    private(set) var token: String?
    private(set) var pending = UserDefaults.standard.stringArray(forKey: "push.pendingClicks") ?? []
    private(set) var busy = Set<String>()
    private(set) var permissionBlocked = Set<String>()
    private(set) var awaitingToken: [String: UUID] = [:]
    private(set) var retryValue: [String: Bool] = [:]
    private(set) var errors: [String: String] = [:]
    private(set) var requested = Set<String>()
    private(set) var enabled = Set<String>()
    private var registration: [String: (token: String, at: Date)] = [:]

    private var environment: String? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "XopcApnsEnvironment") as? String,
              value == "production" || value == "sandbox" else { return nil }
        return value
    }

    private func preference(_ scope: String) -> String {
        "push.enabled." + scope
    }

    private func gatewayIDKey(_ scope: String) -> String {
        "push.gatewayId." + scope
    }

    func gatewayID(forProfileID scope: String) -> String? {
        defaults.string(forKey: gatewayIDKey(scope))
    }

    private func recordGatewayID(_ gatewayID: String?, for scope: String) {
        if let gatewayID, MobilePushClick.validID(gatewayID) {
            defaults.set(gatewayID, forKey: gatewayIDKey(scope))
        }
    }

    func restore(_ configuration: GatewayConfiguration) async {
        guard let scope = configuration.localIdentity, environment != nil, defaults.bool(forKey: preference(scope)) else { return }
        requested.insert(scope)
        // Ask APNs for the current token on each activation.
        UIApplication.shared.registerForRemoteNotifications()
        await sync(configuration)
    }

    func refreshPermission(_ configuration: GatewayConfiguration) async {
        guard let scope = configuration.localIdentity else { return }
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if status == .denied {
            permissionBlocked.insert(scope)
        } else {
            permissionBlocked.remove(scope)
        }
    }

    func setEnabled(_ value: Bool, configuration: GatewayConfiguration) async {
        guard let scope = configuration.localIdentity, !busy.contains(scope) else { return }
        errors[scope] = nil
        retryValue[scope] = value
        if value {
            guard environment != nil else {
                errors[scope] = AppLocalization.resolve("此构建缺少 iOS 推送配置。")
                return
            }
            busy.insert(scope)
            do {
                let allowed = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
                busy.remove(scope)
                guard allowed else { permissionBlocked.insert(scope); return }
                permissionBlocked.remove(scope)
                defaults.set(true, forKey: preference(scope))
                requested.insert(scope)
                if token == nil {
                    waitForToken(scope)
                }
                UIApplication.shared.registerForRemoteNotifications()
                await sync(configuration)
            } catch {
                busy.remove(scope)
                errors[scope] = AppLocalization.resolve("无法获取通知权限，请重试。")
            }
        } else {
            busy.insert(scope)
            defer { busy.remove(scope) }
            do {
                let _: MobilePushResponse = try await GatewayClient(configuration: configuration)
                    .request(path: "/api/devices/me/push", method: "DELETE", timeout: 15)
                defaults.removeObject(forKey: preference(scope))
                requested.remove(scope)
                enabled.remove(scope)
                registration[scope] = nil
            } catch { errors[scope] = AppLocalization.resolve("未能关闭通知，请检查电脑端连接后重试。") }
        }
    }

    private func waitForToken(_ scope: String) {
        let attempt = UUID()
        awaitingToken[scope] = attempt
        Task {
            try? await Task.sleep(for: .seconds(20))
            guard awaitingToken[scope] == attempt else { return }
            awaitingToken[scope] = nil
            errors[scope] = AppLocalization.resolve("暂时无法获取 iOS 推送标识，请重试。")
        }
    }

    func didRegister(_ bytes: Data) {
        let value = bytes.map { String(format: "%02x", $0) }.joined()
        if !value.isEmpty {
            token = value
        }
    }

    func didFailRegistration() {
        for scope in requested {
            awaitingToken[scope] = nil
            errors[scope] = AppLocalization.resolve("无法获取 iOS 推送标识，请重试。")
        }
    }

    func sync(_ configuration: GatewayConfiguration) async {
        guard let scope = configuration.localIdentity, requested.contains(scope),
              !busy.contains(scope) else { return }
        busy.insert(scope)
        defer { busy.remove(scope) }
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if status == .denied {
            await revokeRegistration(configuration, scope: scope)
            return
        }
        permissionBlocked.remove(scope)
        guard status == .authorized || status == .provisional || status == .ephemeral, let token else { return }
        awaitingToken[scope] = nil
        retryValue[scope] = true
        if let recent = registration[scope], recent.token == token, Date().timeIntervalSince(recent.at) < 3600 {
            return
        }
        guard let environment else {
            errors[scope] = AppLocalization.resolve("此构建缺少 iOS 推送配置。")
            return
        }
        do {
            let locale = AppLocalization.selectedLocale.identifier.hasPrefix("zh") ? "zh" : "en"
            let payload = MobilePushRegistration(pushToken: token, locale: locale, environment: environment)
            let response: MobilePushResponse = try await GatewayClient(configuration: configuration)
                .request(path: "/api/devices/me/push", method: "PUT", body: JSONEncoder().encode(payload), timeout: 15,
                         mapHTTPError: { _, error in
                             switch error?.code {
                             case "PUSH_CLOUD_AUTH_REQUIRED": .server(AppLocalization.resolve("请在 Gateway 上重新授权 XOPC Cloud。"))
                             case "PUSH_PLATFORM_UNAVAILABLE": .server(AppLocalization.resolve("XOPC Cloud 暂时无法发送推送。"))
                             default: nil
                             }
                         })
            recordGatewayID(response.gatewayId, for: scope)
            registration[scope] = (token, .now)
            enabled.insert(scope)
            errors[scope] = nil
            mobilePushLog.notice("Registered iOS push notifications with Gateway")
        } catch let error as GatewayClientError {
            errors[scope] = error.localizedDescription
        } catch {
            errors[scope] = AppLocalization.resolve("注册通知失败，请重试。")
        }
    }

    private func revokeRegistration(_ configuration: GatewayConfiguration, scope: String) async {
        permissionBlocked.insert(scope)
        awaitingToken[scope] = nil
        do {
            let _: MobilePushResponse = try await GatewayClient(configuration: configuration)
                .request(path: "/api/devices/me/push", method: "DELETE", timeout: 15)
            enabled.remove(scope)
            registration[scope] = nil
            errors[scope] = "请在系统设置中允许通知。"
        } catch { errors[scope] = "未能同步通知权限，请检查电脑端连接后重试。" }
    }

    func enqueue(_ route: String) {
        guard MobilePushClick.decode(route) != nil, !pending.contains(route) else { return }
        pending = Array((pending + [route]).suffix(32))
        defaults.set(pending, forKey: Self.clicksKey)
    }

    func forget(_ route: String) {
        pending.removeAll { $0 == route }
        defaults.set(pending, forKey: Self.clicksKey)
    }

    private var activeForegroundChat: MobilePushForegroundChat?

    func acknowledge(_ eventID: String, using configuration: GatewayConfiguration) async throws -> MobilePushAckResult {
        let body = try JSONEncoder().encode(["surface": "mobile"])
        let result: MobilePushResponse = try await GatewayClient(configuration: configuration)
            .request(path: "/api/notifications/\(eventID)/ack", method: "POST", body: body, timeout: 15)
        return MobilePushAckResult(target: result.target, browserTakeover: result.browserTakeover)
    }
}

final class MobilePushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        MobilePush.shared.didRegister(deviceToken)
    }

    func application(_: UIApplication, didFailToRegisterForRemoteNotificationsWithError _: Error) {
        MobilePush.shared.didFailRegistration()
    }

    func application(
        _: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        guard let action = userInfo["xopc_action"] as? String, action == "dismiss" else {
            completionHandler(.noData)
            return
        }
        let targetWaitID = userInfo["browserWaitId"] as? String
        let targetConversationID = userInfo["conversationId"] as? String
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            let matching = delivered.compactMap { item -> String? in
                let info = item.request.content.userInfo
                if let targetWaitID, let itemWait = info["browserWaitId"] as? String, itemWait == targetWaitID {
                    return item.request.identifier
                }
                if let targetConversationID, item.request.content.threadIdentifier == "browser-takeover:\(targetConversationID)" {
                    return item.request.identifier
                }
                return nil
            }
            if !matching.isEmpty {
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: matching)
            }
            completionHandler(matching.isEmpty ? .noData : .newData)
        }
    }

    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        if notification.request.trigger is UNPushNotificationTrigger {
            mobilePushLog.notice("Received an APNs notification in the foreground")
        }
        let payload = MobilePushForegroundNotification(userInfo: notification.request.content.userInfo)
        let suppressed = await MainActor.run {
            MobilePush.shared.shouldSuppressForegroundNotification(payload)
        }
        return suppressed ? [] : [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let route = response.notification.request.content.userInfo["xopc_route"] as? String else { return }
        await MobilePush.shared.enqueue(route)
    }
}

struct MobilePushForegroundChat: Equatable, Sendable {
    let owner: UUID
    let gatewayID: String
    let conversationID: String
}

struct MobilePushForegroundNotification: Sendable {
    let route: String?
    let kind: String?
    let category: String?
    let browserWaitID: String?
    let conversationID: String?

    init(userInfo: [AnyHashable: Any]) {
        route = Self.nonEmpty(userInfo["xopc_route"])
        kind = Self.nonEmpty(userInfo["kind"])
        category = Self.nonEmpty(userInfo["category"])
        browserWaitID = Self.nonEmpty(userInfo["browserWaitId"])
        conversationID = Self.nonEmpty(userInfo["conversationId"])
    }

    private static func nonEmpty(_ raw: Any?) -> String? {
        guard let value = raw as? String, !value.isEmpty else { return nil }
        return value
    }
}

@MainActor
extension MobilePush {
    func setActiveForegroundChat(owner: UUID, gatewayID: String?, conversationID: String?) {
        guard let gatewayID, !gatewayID.isEmpty, let conversationID, !conversationID.isEmpty else {
            clearActiveForegroundChat(owner: owner)
            return
        }
        activeForegroundChat = MobilePushForegroundChat(owner: owner, gatewayID: gatewayID, conversationID: conversationID)
    }

    func clearActiveForegroundChat(owner: UUID) {
        if activeForegroundChat?.owner == owner {
            activeForegroundChat = nil
        }
    }

    func shouldSuppressForegroundNotification(_ notification: MobilePushForegroundNotification) -> Bool {
        guard let active = activeForegroundChat else { return false }
        if notification.kind == "browser_takeover" || notification.category == "browser_takeover" {
            return false
        }
        if notification.browserWaitID != nil {
            return false
        }
        guard let route = notification.route, let payload = Self.decodeRouteJSON(route) else { return false }
        if Self.isBrowserTakeoverRoute(payload) {
            return false
        }
        guard let gatewayID = payload["gatewayId"] as? String, gatewayID == active.gatewayID else { return false }
        let targetConversation = notification.conversationID
            ?? Self.nonEmptyString(payload["conversationId"])
            ?? Self.nonEmptyString((payload["target"] as? [String: Any])?["conversationId"])
        return targetConversation == active.conversationID
    }

    private static func nonEmptyString(_ raw: Any?) -> String? {
        guard let value = raw as? String, !value.isEmpty else { return nil }
        return value
    }

    private static func decodeRouteJSON(_ value: String) -> [String: Any]? {
        guard value.count <= 6000 else { return nil }
        var base64 = value
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder > 0 {
            base64 += String(repeating: "=", count: 4 - remainder)
        }
        guard let data = Data(base64Encoded: base64),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return object
    }

    private static func isBrowserTakeoverRoute(_ payload: [String: Any]) -> Bool {
        func matches(_ dict: [String: Any]) -> Bool {
            let kind = dict["kind"] as? String
            if kind == "browser_takeover" {
                return true
            }
            if kind == "chat", let waitID = dict["browserWaitId"] as? String, !waitID.isEmpty {
                return true
            }
            return false
        }
        if matches(payload) {
            return true
        }
        if let target = payload["target"] as? [String: Any], matches(target) {
            return true
        }
        return false
    }
}
