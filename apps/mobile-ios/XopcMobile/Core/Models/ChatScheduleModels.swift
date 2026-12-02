import Foundation

enum ChatScheduleConstants {
    static let minIntervalMs = 60000
    static let defaultMaxRuns = 50
    static let defaultMaxFailures = 3
    static let defaultExpiresHours = 24
    static let intervalPresetMinutes = [5, 10, 15, 30, 60]
}

enum ChatScheduleMode: String, Codable, CaseIterable, Hashable, Sendable {
    case watch
    case direct
}

enum ChatScheduleStatus: String, Codable, Hashable, Sendable {
    case draft
    case active
    case paused
    case completed
    case expired
    case failed
    case cancelled

    var isTerminal: Bool {
        self == .completed || self == .expired || self == .failed
    }
}

enum ChatScheduleStoppedBy: String, Codable, Hashable, Sendable {
    case user
    case agentTool = "agent_tool"
    case watcher
    case maxRuns = "max_runs"
    case expired
    case consecutiveFailures = "consecutive_failures"
    case transcriptReset = "transcript_reset"
}

enum ChatScheduleRunStatus: String, Codable, Hashable, Sendable {
    case running
    case succeeded
    case noop
    case skipped
    case failed
    case cancelled
}

enum ChatScheduleWatchDecision: String, Codable, Hashable, Sendable {
    case noop
    case dispatch
    case stop
}

enum ChatScheduleSkipReason: String, Codable, Hashable, Sendable {
    case activeRun = "active_run"
    case queuedInputs = "queued_inputs"
    case awaitingClarification = "awaiting_clarification"
    case awaitingSecret = "awaiting_secret"
    case sessionBlocked = "session_blocked"
}

enum ChatScheduleRule: Codable, Equatable, Hashable, Sendable {
    case interval(everyMs: Int, anchorMs: Int64? = nil)
    case cron(expr: String, timeZone: String? = nil)

    private enum CodingKeys: String, CodingKey {
        case kind
        case everyMs
        case anchorMs
        case expr
        case timeZone = "tz"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "interval":
            let everyMs = try container.decode(Int.self, forKey: .everyMs)
            let anchorMs = try container.decodeIfPresent(Int64.self, forKey: .anchorMs)
            self = .interval(everyMs: everyMs, anchorMs: anchorMs)
        case "cron":
            let expr = try container.decode(String.self, forKey: .expr)
            let timeZone = try container.decodeIfPresent(String.self, forKey: .timeZone)
            self = .cron(expr: expr, timeZone: timeZone)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unsupported schedule rule kind: \(kind)"
            )
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .interval(everyMs, anchorMs):
            try container.encode("interval", forKey: .kind)
            try container.encode(everyMs, forKey: .everyMs)
            try container.encodeIfPresent(anchorMs, forKey: .anchorMs)
        case let .cron(expr, timeZone):
            try container.encode("cron", forKey: .kind)
            try container.encode(expr, forKey: .expr)
            try container.encodeIfPresent(timeZone, forKey: .timeZone)
        }
    }
}

struct ChatSchedule: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let conversationId: String
    let transcriptId: String
    let mode: ChatScheduleMode
    let status: ChatScheduleStatus
    let prompt: String
    let watchPrompt: String?
    let watcherState: String?
    let watcherAgentId: String?
    let watcherModel: String?
    let schedule: ChatScheduleRule
    let stopCondition: String?
    let busyPolicy: String
    let maxRuns: Int?
    let runCount: Int
    let skipCount: Int
    let consecutiveFailures: Int
    let maxConsecutiveFailures: Int
    let expiresAtMs: Int64?
    let nextRunAtMs: Int64?
    let lastRunAtMs: Int64?
    let lastRunStatus: ChatScheduleRunStatus?
    let stoppedReason: String?
    let stoppedEvidence: String?
    let stoppedBy: ChatScheduleStoppedBy?
    let stoppedAtMs: Int64?
    let createdAtMs: Int64
    let updatedAtMs: Int64
}

struct ChatScheduleRun: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let scheduleId: String
    let conversationId: String
    let roundNumber: Int
    let status: ChatScheduleRunStatus
    let decision: ChatScheduleWatchDecision?
    let skipReason: ChatScheduleSkipReason?
    let sessionInputId: String?
    let agentRunId: String?
    let stoppedSchedule: Bool
    let stopReason: String?
    let stopEvidence: String?
    let watcherSummary: String?
    let summary: String?
    let error: String?
    let triggeredAtMs: Int64
    let finishedAtMs: Int64?
}

struct ChatScheduleStatePayload: Codable, Equatable, Sendable {
    let conversationId: String
    let schedule: ChatSchedule?
    let draft: ChatSchedule?
    let runs: [ChatScheduleRun]

    var latestRun: ChatScheduleRun? {
        runs.first
    }
}

struct ChatScheduleProposalPresentation: Codable, Equatable, Identifiable, Sendable {
    let scheduleId: String
    let conversationId: String
    let mode: ChatScheduleMode
    let prompt: String
    let watchPrompt: String?
    let watcherAgentId: String?
    let watcherModel: String?
    let schedule: ChatScheduleRule
    let stopCondition: String?
    let maxRuns: Int?
    let expiresInHours: Double?
    let missingDetails: [String]?
    let hasBaseline: Bool?

    var id: String {
        scheduleId
    }

    private enum CodingKeys: String, CodingKey {
        case scheduleId
        case conversationId
        case mode
        case prompt
        case watchPrompt
        case watcherAgentId
        case watcherModel
        case schedule
        case stopCondition
        case maxRuns
        case expiresInHours
        case missingDetails
        case hasBaseline
    }

    init(
        scheduleId: String,
        conversationId: String,
        mode: ChatScheduleMode,
        prompt: String,
        watchPrompt: String? = nil,
        watcherAgentId: String? = nil,
        watcherModel: String? = nil,
        schedule: ChatScheduleRule,
        stopCondition: String? = nil,
        maxRuns: Int? = nil,
        expiresInHours: Double? = nil,
        missingDetails: [String]? = nil,
        hasBaseline: Bool? = nil
    ) {
        self.scheduleId = scheduleId
        self.conversationId = conversationId
        self.mode = mode
        self.prompt = prompt
        self.watchPrompt = watchPrompt
        self.watcherAgentId = watcherAgentId
        self.watcherModel = watcherModel
        self.schedule = schedule
        self.stopCondition = stopCondition
        self.maxRuns = maxRuns
        self.expiresInHours = expiresInHours
        self.missingDetails = missingDetails
        self.hasBaseline = hasBaseline
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        scheduleId = try container.decode(String.self, forKey: .scheduleId)
        conversationId = try container.decode(String.self, forKey: .conversationId)
        mode = try container.decodeIfPresent(ChatScheduleMode.self, forKey: .mode) ?? .watch
        prompt = try container.decode(String.self, forKey: .prompt)
        watchPrompt = try container.decodeIfPresent(String.self, forKey: .watchPrompt)
        watcherAgentId = try container.decodeIfPresent(String.self, forKey: .watcherAgentId)
        watcherModel = try container.decodeIfPresent(String.self, forKey: .watcherModel)
        schedule = try container.decode(ChatScheduleRule.self, forKey: .schedule)
        stopCondition = try container.decodeIfPresent(String.self, forKey: .stopCondition)
        maxRuns = try container.decodeIfPresent(Int.self, forKey: .maxRuns)
        expiresInHours = try container.decodeIfPresent(Double.self, forKey: .expiresInHours)
        missingDetails = try container.decodeIfPresent([String].self, forKey: .missingDetails)
        hasBaseline = try container.decodeIfPresent(Bool.self, forKey: .hasBaseline)
    }
}

enum ChatScheduleNullablePatch<Value: Encodable & Equatable & Sendable>: Equatable, Sendable {
    case unchanged
    case clear
    case value(Value)
}

struct CreateChatScheduleInput: Encodable, Equatable, Sendable {
    let mode: ChatScheduleMode
    let prompt: String
    var watchPrompt: String?
    var watcherAgentId: String?
    var watcherModel: String?
    let schedule: ChatScheduleRule
    var stopCondition: String?
    var maxRuns: Int?
    var maxConsecutiveFailures: Int?
    var expiresInHours: Double?
}

struct UpdateChatScheduleInput: Encodable, Equatable, Sendable {
    var mode: ChatScheduleMode?
    var prompt: String?
    var watchPrompt: ChatScheduleNullablePatch<String> = .unchanged
    var watcherAgentId: ChatScheduleNullablePatch<String> = .unchanged
    var watcherModel: ChatScheduleNullablePatch<String> = .unchanged
    var schedule: ChatScheduleRule?
    var stopCondition: ChatScheduleNullablePatch<String> = .unchanged
    var status: ChatScheduleStatus?
    var maxRuns: ChatScheduleNullablePatch<Int> = .unchanged
    var maxConsecutiveFailures: Int?
    var expiresInHours: ChatScheduleNullablePatch<Double> = .unchanged
    var stoppedReason: String?

    private enum CodingKeys: String, CodingKey {
        case mode, prompt, watchPrompt, watcherAgentId, watcherModel, schedule
        case stopCondition, status, maxRuns, maxConsecutiveFailures, expiresInHours, stoppedReason
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(mode, forKey: .mode)
        try container.encodeIfPresent(prompt, forKey: .prompt)
        try encodeNullable(watchPrompt, forKey: .watchPrompt, into: &container)
        try encodeNullable(watcherAgentId, forKey: .watcherAgentId, into: &container)
        try encodeNullable(watcherModel, forKey: .watcherModel, into: &container)
        try container.encodeIfPresent(schedule, forKey: .schedule)
        try encodeNullable(stopCondition, forKey: .stopCondition, into: &container)
        try container.encodeIfPresent(status, forKey: .status)
        try encodeNullable(maxRuns, forKey: .maxRuns, into: &container)
        try container.encodeIfPresent(maxConsecutiveFailures, forKey: .maxConsecutiveFailures)
        try encodeNullable(expiresInHours, forKey: .expiresInHours, into: &container)
        try container.encodeIfPresent(stoppedReason, forKey: .stoppedReason)
    }

    private func encodeNullable(
        _ patch: ChatScheduleNullablePatch<some Encodable & Equatable & Sendable>,
        forKey key: CodingKeys,
        into container: inout KeyedEncodingContainer<CodingKeys>
    ) throws {
        switch patch {
        case .unchanged:
            break
        case .clear:
            try container.encodeNil(forKey: key)
        case let .value(wrapped):
            try container.encode(wrapped, forKey: key)
        }
    }
}

struct ChatScheduleMutationPayload: Decodable, Equatable, Sendable {
    let schedule: ChatSchedule
    let state: ChatScheduleStatePayload
}

struct ChatScheduleDeletePayload: Decodable, Equatable, Sendable {
    let deleted: Bool
    let state: ChatScheduleStatePayload
}

struct ChatScheduleTriggerPayload: Decodable, Equatable, Sendable {
    let triggered: Bool
    let run: ChatScheduleRun
    let skipReason: ChatScheduleSkipReason?
    let state: ChatScheduleStatePayload
}

struct ChatScheduleTriggerResult: Equatable, Sendable {
    let triggered: Bool
    let run: ChatScheduleRun
    let skipReason: ChatScheduleSkipReason?
    let state: ChatScheduleStatePayload
    let errorMessage: String?
}
