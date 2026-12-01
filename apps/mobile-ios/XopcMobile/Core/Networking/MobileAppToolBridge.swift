import Foundation
import UIKit
import UserNotifications

struct MobileAppUIStateSnapshot: Sendable {
    let activeTab: String
    let visibleTabs: [String]
    let appearance: String
    let colorPreset: String
    let language: String
}

@MainActor
final class MobileAppToolBridge {
    static let shared = MobileAppToolBridge()

    struct Hooks {
        let readUIState: () -> MobileAppUIStateSnapshot
        let openUI: (_ target: String, _ tab: String?, _ spaceId: String?) -> Bool
        let setAppearance: (_ appearance: String?, _ colorPreset: String?) -> (appearance: String, colorPreset: String)
    }

    private var hooks: Hooks?

    func register(_ hooks: Hooks) {
        self.hooks = hooks
    }

    func executeJSON(toolName: String, argumentsJSON: Data) async throws -> Data {
        guard let arguments = try JSONSerialization.jsonObject(with: argumentsJSON) as? [String: Any] else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Expected an arguments object")
        }
        let result = try await execute(toolName: toolName, arguments: arguments)
        return try JSONSerialization.data(withJSONObject: result)
    }

    func execute(toolName: String, arguments: [String: Any]) async throws -> [String: Any] {
        switch toolName {
        case "provider_mobile_app.check_interactive":
            try executeCheckInteractive(arguments)
        case "provider_mobile_app.get_ui_state":
            try executeGetUIState(arguments)
        case "provider_mobile_app.open_ui":
            try executeOpenUI(arguments)
        case "provider_mobile_app.set_appearance":
            try executeSetAppearance(arguments)
        case "provider_mobile_app.clipboard_write":
            try executeClipboardWrite(arguments)
        case "provider_mobile_app.share_content":
            try executeShareContent(arguments)
        case "provider_mobile_app.schedule_reminder":
            try await executeScheduleReminder(arguments)
        case "provider_mobile_app.scan_document":
            try await executeScanDocument(arguments)
        default:
            throw MobileAppToolError.failure(code: "TOOL_NOT_FOUND", message: "Unknown mobile_app tool")
        }
    }

    private func executeCheckInteractive(_ arguments: [String: Any]) throws -> [String: Any] {
        guard arguments.isEmpty else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Unexpected arguments")
        }
        return ["active": true]
    }

    private func executeGetUIState(_ arguments: [String: Any]) throws -> [String: Any] {
        guard arguments.isEmpty else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Unexpected arguments")
        }
        let state = currentUIState()
        return [
            "activeTab": state.activeTab,
            "visibleTabs": state.visibleTabs,
            "appearance": state.appearance,
            "colorPreset": state.colorPreset,
            "language": state.language
        ]
    }

    private func executeOpenUI(_ arguments: [String: Any]) throws -> [String: Any] {
        guard let target = arguments["target"] as? String,
              ["tab", "space", "spaces_hub", "bottom_tab_editor", "settings", "search"].contains(target)
        else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid open_ui target")
        }
        let tab = arguments["tab"] as? String
        let spaceId = arguments["spaceId"] as? String
        if target == "tab", let tab, !["ada", "conversations", "workbench", "notes", "library"].contains(tab) {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid tab")
        }
        let trimmedSpaceId = spaceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if target == "space", trimmedSpaceId.isEmpty {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "spaceId is required")
        }
        let opened = hooks?.openUI(target, tab, spaceId) ?? false
        return ["opened": opened, "target": target]
    }

    private func executeSetAppearance(_ arguments: [String: Any]) throws -> [String: Any] {
        let appearance = arguments["appearance"] as? String
        let colorPreset = arguments["colorPreset"] as? String
        if let appearance, !["system", "light", "dark"].contains(appearance) {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid appearance")
        }
        if let colorPreset, !["default", "porcelain", "emerald", "clay"].contains(colorPreset) {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid colorPreset")
        }
        let result = applyAppearance(appearance: appearance, colorPreset: colorPreset)
        return ["appearance": result.appearance, "colorPreset": result.colorPreset]
    }

    private func executeClipboardWrite(_ arguments: [String: Any]) throws -> [String: Any] {
        guard let text = arguments["text"] as? String, !text.isEmpty, text.count <= 20000 else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid clipboard text")
        }
        UIPasteboard.general.string = text
        return ["copied": true, "length": text.count]
    }

    private func executeShareContent(_ arguments: [String: Any]) throws -> [String: Any] {
        guard let text = arguments["text"] as? String, !text.isEmpty, text.count <= 20000 else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid share text")
        }
        let title = arguments["title"] as? String
        guard let presenter = MobileAppDocumentScanner.topViewController() else {
            throw MobileAppToolError.failure(code: "ENDPOINT_NOT_FOREGROUND", message: "No active screen for share sheet")
        }
        let controller = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        if let title, !title.isEmpty {
            controller.setValue(title, forKey: "subject")
        }
        if let popover = controller.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
        }
        presenter.present(controller, animated: true)
        return ["presented": true]
    }

    private func executeScheduleReminder(_ arguments: [String: Any]) async throws -> [String: Any] {
        guard let title = arguments["title"] as? String,
              !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              title.count <= 200,
              let seconds = (arguments["afterSeconds"] as? NSNumber)?.intValue,
              seconds >= 5, seconds <= 604_800
        else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid reminder parameters")
        }
        let body = (arguments["body"] as? String) ?? ""
        return try await scheduleLocalReminder(title: title, body: body, afterSeconds: seconds)
    }

    private func executeScanDocument(_ arguments: [String: Any]) async throws -> [String: Any] {
        guard let mode = arguments["mode"] as? String, mode == "document" || mode == "qr" else {
            throw MobileAppToolError.failure(code: "INVALID_ARGUMENTS", message: "Invalid scan mode")
        }
        let scanned = try await MobileAppDocumentScanner.shared.scan(mode: mode)
        return [
            "mode": scanned.mode,
            "text": scanned.text,
            "pageCount": scanned.pageCount
        ]
    }

    private func currentUIState() -> MobileAppUIStateSnapshot {
        if let hooks {
            return hooks.readUIState()
        }
        let defaults = UserDefaults.standard
        let appearance = defaults.string(forKey: "app.appearance") ?? "system"
        let colorPreset = defaults.string(forKey: "app.colorPreset") ?? "default"
        let language = defaults.string(forKey: "app.language") ?? "system"
        return MobileAppUIStateSnapshot(
            activeTab: "ada",
            visibleTabs: ["ada", "conversations", "workbench", "notes", "library"],
            appearance: ["system", "light", "dark"].contains(appearance) ? appearance : "system",
            colorPreset: ["default", "porcelain", "emerald", "clay"].contains(colorPreset) ? colorPreset : "default",
            language: language
        )
    }

    private func applyAppearance(appearance: String?, colorPreset: String?) -> (appearance: String, colorPreset: String) {
        if let hooks {
            return hooks.setAppearance(appearance, colorPreset)
        }
        let defaults = UserDefaults.standard
        if let appearance {
            defaults.set(appearance, forKey: "app.appearance")
        }
        if let colorPreset {
            defaults.set(colorPreset, forKey: "app.colorPreset")
        }
        let currentAppearance = defaults.string(forKey: "app.appearance") ?? "system"
        let currentPreset = defaults.string(forKey: "app.colorPreset") ?? "default"
        return (
            ["system", "light", "dark"].contains(currentAppearance) ? currentAppearance : "system",
            ["default", "porcelain", "emerald", "clay"].contains(currentPreset) ? currentPreset : "default"
        )
    }

    private func scheduleLocalReminder(title: String, body: String, afterSeconds: Int) async throws -> [String: Any] {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
            if !granted {
                throw MobileAppToolError.failure(code: "PERMISSION_DENIED", message: "Notification permission denied")
            }
        } else if settings.authorizationStatus == .denied {
            throw MobileAppToolError.failure(code: "PERMISSION_DENIED", message: "Notification permission denied")
        }
        let reminderId = "xopc-reminder-\(UUID().uuidString.lowercased())"
        let content = UNMutableNotificationContent()
        content.title = title
        if !body.isEmpty {
            content.body = String(body.prefix(500))
        }
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: TimeInterval(afterSeconds), repeats: false)
        let request = UNNotificationRequest(identifier: reminderId, content: content, trigger: trigger)
        try await center.add(request)
        let fireAtMs = Int64(Date().timeIntervalSince1970 * 1000) + Int64(afterSeconds) * 1000
        return [
            "scheduled": true,
            "reminderId": reminderId,
            "fireAtMs": fireAtMs
        ]
    }
}
