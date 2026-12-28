import AppIntents
import Observation
import SwiftUI

enum XopcQuickAction: String, Sendable {
    case askAssistant
    case openConversations
    case importSpaceRemix
}

struct PendingQuickAction: Equatable, Sendable {
    let id = UUID()
    let action: XopcQuickAction
    let prompt: String?
}

/// Cold-start-safe quick action queue drained by `AppRootView` once paired and mounted.
@MainActor
@Observable
final class XopcQuickActionStore {
    static let shared = XopcQuickActionStore()
    private(set) var pending: PendingQuickAction?

    func enqueue(_ action: XopcQuickAction, prompt: String? = nil) {
        let trimmed = prompt?.trimmingCharacters(in: .whitespacesAndNewlines)
        pending = PendingQuickAction(action: action, prompt: trimmed?.isEmpty == false ? trimmed : nil)
    }

    func consume() -> PendingQuickAction? {
        let current = pending
        pending = nil
        return current
    }
}

/// Deep-link inbox for `xopc://spaces/import?url=...` handoff into `SpacesHubView`.
@MainActor
@Observable
final class XopcSpaceRemixInbox {
    static let shared = XopcSpaceRemixInbox()
    private(set) var pendingURL: String?

    func enqueue(_ url: String) {
        pendingURL = url.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func consume() -> String? {
        let current = pendingURL
        pendingURL = nil
        return current
    }
}

struct OpenXopcAssistantIntent: AppIntent {
    static let title: LocalizedStringResource = "问问 xopc"
    static let description = IntentDescription("打开 xopc 助手对话，并可选预填提问内容。")
    static let openAppWhenRun = true

    @Parameter(title: "问题内容")
    var prompt: String?

    @MainActor
    func perform() async throws -> some IntentResult {
        XopcQuickActionStore.shared.enqueue(.askAssistant, prompt: prompt)
        return .result()
    }
}

struct OpenXopcConversationsIntent: AppIntent {
    static let title: LocalizedStringResource = "打开 xopc 对话"
    static let description = IntentDescription("快速打开 xopc 最近对话。")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        XopcQuickActionStore.shared.enqueue(.openConversations)
        return .result()
    }
}

struct XopcAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: OpenXopcAssistantIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "Open \(.applicationName) assistant"
            ],
            shortTitle: "问问 xopc",
            systemImageName: "sparkles"
        )
        AppShortcut(
            intent: OpenXopcConversationsIntent(),
            phrases: [
                "Open \(.applicationName) chats"
            ],
            shortTitle: "打开对话",
            systemImageName: "bubble.left.and.bubble.right"
        )
    }
}

@main
struct XopcMobileApp: App {
    @UIApplicationDelegateAdaptor(MobilePushDelegate.self) private var pushDelegate

    init() {
        #if DEBUG
            if ProcessInfo.processInfo.environment["XOPC_UI_TEST_RESET_NAVIGATION"] == "1" {
                let defaults = UserDefaults.standard
                for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("navigation.") {
                    defaults.removeObject(forKey: key)
                }
            }
        #endif
        if let language = ProcessInfo.processInfo.environment["XOPC_UI_TEST_LANGUAGE"] {
            UserDefaults.standard.set(language, forKey: "app.language")
        }
    }

    var body: some Scene {
        WindowGroup {
            AppRootView()
        }
    }
}
