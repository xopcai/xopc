import Foundation

enum ExperiencePreset: String, Codable, CaseIterable, Sendable {
    case focused
    case standard
    case full

    func label(isZh: Bool) -> String {
        switch self {
        case .focused: isZh ? "专注" : "Focused"
        case .standard: isZh ? "标准" : "Standard"
        case .full: isZh ? "完整" : "Full"
        }
    }

    func description(isZh: Bool) -> String {
        switch self {
        case .focused: isZh ? "2 Tab 起步，随使用自动生长" : "Starts with 2 tabs, grows on use"
        case .standard: isZh ? "常驻 Ada、对话、工作台与笔记" : "Ada, Chats, Workbench, and Notes"
        case .full: isZh ? "展开全部 5 个底栏与专业菜单" : "All 5 tabs and full drawer sections"
        }
    }
}

enum DisclosureModuleID: String, Codable, CaseIterable, Sendable {
    case tasks
    case projects
    case calendar
    case automations
    case space
    case apps
    case capabilities
}

struct ModuleDisclosureEntry: Codable, Equatable, Sendable {
    var unlocked: Bool
    var pinnedInNav: Bool
    var unlockedAt: Int?
    var source: String?
    var seenSpotlight: Bool?

    static let locked = ModuleDisclosureEntry(unlocked: false, pinnedInNav: false, seenSpotlight: false)
}

struct WorkspaceDisclosureModules: Codable, Equatable, Sendable {
    var tasks: ModuleDisclosureEntry = .locked
    var projects: ModuleDisclosureEntry = .locked
    var calendar: ModuleDisclosureEntry = .locked
    var automations: ModuleDisclosureEntry = .locked
    var space: ModuleDisclosureEntry = .locked
    var apps: ModuleDisclosureEntry = .locked
    var capabilities: ModuleDisclosureEntry = .locked

    subscript(_ id: DisclosureModuleID) -> ModuleDisclosureEntry {
        get {
            switch id {
            case .tasks: tasks
            case .projects: projects
            case .calendar: calendar
            case .automations: automations
            case .space: space
            case .apps: apps
            case .capabilities: capabilities
            }
        }
        set {
            switch id {
            case .tasks: tasks = newValue
            case .projects: projects = newValue
            case .calendar: calendar = newValue
            case .automations: automations = newValue
            case .space: space = newValue
            case .apps: apps = newValue
            case .capabilities: capabilities = newValue
            }
        }
    }
}

struct WorkspaceDisclosureState: Codable, Equatable, Sendable {
    var version: Int = 1
    var preset: ExperiencePreset = .focused
    var firstSeenAt: Int = 0
    var completedTurns: Int = 0
    var activeDays: [String] = []
    var modules: WorkspaceDisclosureModules = .init()

    static let defaultFocused = WorkspaceDisclosureState(preset: .focused)

    func isCoreTabUnlocked(_ tab: ReplaceableMobileTab) -> Bool {
        switch preset {
        case .full:
            return true
        case .standard:
            switch tab {
            case .conversations, .workbench, .notes:
                return true
            case .library:
                return modules.space.unlocked
            }
        case .focused:
            switch tab {
            case .conversations:
                return true
            case .workbench:
                return modules.tasks.unlocked || modules.projects.unlocked || modules.automations.unlocked
            case .notes, .library:
                return modules.space.unlocked
            }
        }
    }

    func isWorkPageVisible(_ page: WorkPage) -> Bool {
        if preset == .full { return true }
        switch page {
        case .progress, .tasks:
            return true
        case .projects:
            return preset == .standard || modules.projects.unlocked
        }
    }
}

private struct WorkspaceDisclosureEnvelope: Decodable {
    let ok: Bool?
    let state: WorkspaceDisclosureState
}

struct WorkspaceDisclosurePatch: Encodable, Sendable {
    struct ModulePatch: Encodable, Sendable {
        var unlocked: Bool?
        var pinnedInNav: Bool?
        var seenSpotlight: Bool?
        var source: String?
    }

    var preset: ExperiencePreset?
    var modules: [String: ModulePatch]?
}

private struct WorkspaceDisclosureUnlockBody: Encodable {
    let module: String
    let pinInNav: Bool
    let source: String
}

extension GatewayClient {
    func fetchWorkspaceDisclosure() async throws -> WorkspaceDisclosureState {
        let envelope: WorkspaceDisclosureEnvelope = try await request(path: "/api/workspace/disclosure")
        return envelope.state
    }

    func patchWorkspaceDisclosure(_ patch: WorkspaceDisclosurePatch) async throws -> WorkspaceDisclosureState {
        let body = try JSONEncoder().encode(patch)
        let envelope: WorkspaceDisclosureEnvelope = try await request(
            path: "/api/workspace/disclosure",
            method: "PATCH",
            body: body
        )
        return envelope.state
    }

    func unlockWorkspaceDisclosureModule(
        _ module: DisclosureModuleID,
        pinInNav: Bool = true,
        source: String = "auto"
    ) async throws -> WorkspaceDisclosureState {
        let body = try JSONEncoder().encode(
            WorkspaceDisclosureUnlockBody(module: module.rawValue, pinInNav: pinInNav, source: source)
        )
        let envelope: WorkspaceDisclosureEnvelope = try await request(
            path: "/api/workspace/disclosure/unlock",
            method: "POST",
            body: body
        )
        return envelope.state
    }
}
