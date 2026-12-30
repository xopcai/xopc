import Foundation

struct VoiceCallSummary: Decodable, Equatable, Sendable {
    let callId: String
    let durationMs: Int64
    let language: String?
    let tasks: [VoiceCallSummaryTask]
    let approvals: [VoiceCallSummaryApproval]
    let artifacts: [VoiceCallSummaryArtifact]
    let attachmentsCount: Int

    private enum CodingKeys: String, CodingKey {
        case callId, durationMs, language, tasks, approvals, artifacts, attachmentsCount
    }

    init(
        callId: String,
        durationMs: Int64,
        language: String? = nil,
        tasks: [VoiceCallSummaryTask] = [],
        approvals: [VoiceCallSummaryApproval] = [],
        artifacts: [VoiceCallSummaryArtifact] = [],
        attachmentsCount: Int = 0
    ) {
        self.callId = callId
        self.durationMs = durationMs
        self.language = language
        self.tasks = tasks
        self.approvals = approvals
        self.artifacts = artifacts
        self.attachmentsCount = attachmentsCount
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        callId = try container.decode(String.self, forKey: .callId)
        durationMs = try container.decodeIfPresent(Int64.self, forKey: .durationMs) ?? 0
        language = try container.decodeIfPresent(String.self, forKey: .language)
        tasks = try container.decodeIfPresent([VoiceCallSummaryTask].self, forKey: .tasks) ?? []
        approvals = try container.decodeIfPresent([VoiceCallSummaryApproval].self, forKey: .approvals) ?? []
        artifacts = try container.decodeIfPresent([VoiceCallSummaryArtifact].self, forKey: .artifacts) ?? []
        attachmentsCount = try max(0, container.decodeIfPresent(Int.self, forKey: .attachmentsCount) ?? 0)
    }

    var hasOutcomes: Bool {
        !tasks.isEmpty || !approvals.isEmpty || !artifacts.isEmpty || attachmentsCount > 0
    }

    func formattedDuration(isChinese: Bool) -> String {
        let totalSec = max(0, Int((Double(max(0, durationMs)) / 1000.0).rounded()))
        let hours = totalSec / 3600
        let mins = (totalSec % 3600) / 60
        let secs = totalSec % 60
        if isChinese {
            if hours > 0 {
                return mins > 0 ? "\(hours)小时\(mins)分" : "\(hours)小时"
            }
            if mins > 0 {
                return secs > 0 ? "\(mins)分\(secs)秒" : "\(mins)分钟"
            }
            return "\(secs)秒"
        }
        if hours > 0 {
            return mins > 0 ? "\(hours)h \(mins)m" : "\(hours)h"
        }
        if mins > 0 {
            return secs > 0 ? "\(mins)m \(secs)s" : "\(mins)m"
        }
        return "\(secs)s"
    }

    func displayTaskTitle(at index: Int, isChinese: Bool) -> String {
        guard tasks.indices.contains(index) else {
            return isChinese ? "后台任务" : "Background task"
        }
        if let sanitized = Self.sanitizeTitle(tasks[index].title) {
            return sanitized
        }
        let unnamedIndices = tasks.indices.filter { Self.sanitizeTitle(tasks[$0].title) == nil }
        let base = isChinese ? "后台任务" : "Background task"
        if unnamedIndices.count > 1, let ordinal = unnamedIndices.firstIndex(of: index) {
            return "\(base) \(ordinal + 1)"
        }
        return base
    }

    static func sanitizeTitle(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let collapsed = raw
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        let stripped = collapsed.replacingOccurrences(of: #"^[#>*\-\s]+"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stripped.isEmpty, UUID(uuidString: stripped) == nil else { return nil }
        return stripped
    }
}

struct VoiceCallSummaryTask: Decodable, Equatable, Identifiable, Sendable {
    let taskId: String
    let title: String?
    let status: String
    let tools: [String]?

    var id: String {
        taskId
    }

    var openURL: URL? {
        guard ChatMessageLink.validResourceID(taskId) else { return nil }
        var parts = URLComponents()
        parts.scheme = "xopc"
        parts.host = "open"
        parts.queryItems = [
            URLQueryItem(name: "kind", value: "task"),
            URLQueryItem(name: "id", value: taskId)
        ]
        return parts.url
    }

    func localizedStatus(isChinese: Bool) -> String {
        switch status.lowercased() {
        case "running": isChinese ? "后台处理中" : "Running"
        case "completed": isChinese ? "已完成" : "Completed"
        case "failed": isChinese ? "未完成" : "Failed"
        case "cancelled": isChinese ? "已取消" : "Cancelled"
        case "suspended": isChinese ? "待确认" : "Needs attention"
        default: status
        }
    }
}

struct VoiceCallSummaryApproval: Decodable, Equatable, Identifiable, Sendable {
    let requestId: String
    let title: String
    let decision: String
    let riskLevel: String?

    var id: String {
        requestId
    }

    func displayTitle(isChinese: Bool) -> String {
        VoiceCallSummary.sanitizeTitle(title) ?? (isChinese ? "操作确认" : "Action approval")
    }

    func localizedDecision(isChinese: Bool) -> String {
        switch decision.lowercased() {
        case "approved": isChinese ? "已同意" : "Approved"
        case "rejected": isChinese ? "已拒绝" : "Rejected"
        case "expired": isChinese ? "已过期" : "Expired"
        case "pending": isChinese ? "待确认" : "Pending"
        default: decision
        }
    }
}

struct VoiceCallSummaryArtifact: Decodable, Equatable, Identifiable, Sendable {
    let artifactId: String
    let kind: String
    let title: String

    var id: String {
        artifactId
    }

    func displayTitle(isChinese: Bool) -> String {
        VoiceCallSummary.sanitizeTitle(title) ?? (isChinese ? "任务结果" : "Task result")
    }

    func localizedKind(isChinese: Bool) -> String? {
        let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty, normalized != "summary" else { return nil }
        switch normalized {
        case "code": return isChinese ? "代码" : "Code"
        case "table": return isChinese ? "表格" : "Table"
        default: return kind.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }
}
