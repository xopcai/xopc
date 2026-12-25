import Foundation

struct LiveTimelineEntry: Equatable, Identifiable, Sendable {
    let id: String
    let kind: String // "milestone" | "tool"
    var label: String?
    var ambientLabel: String?
    var target: String?
    var detail: String?
    var durationMs: Int?
    var isInternal: Bool = false
    var status: String
}

struct LiveStepRow: Equatable, Identifiable, Sendable {
    let id: String
    let kind: String // "milestone" | "tool"
    let title: String
    let target: String?
    let count: Int
    let meta: String?
    let status: String
}

private let milestoneLiveStatusSources: Set<String> = ["thinking", "plan", "narrator", "retry"]

private func trimmedNonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
        return nil
    }
    return trimmed
}

private func stripZhOngoingPrefix(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("正在") {
        let stripped = String(trimmed.dropFirst(2)).trimmingCharacters(in: .whitespacesAndNewlines)
        if !stripped.isEmpty { return stripped }
    }
    return trimmed
}

private func formatStepDurationMs(_ durationMs: Int?) -> String? {
    guard let durationMs, durationMs >= 100 else { return nil }
    if durationMs < 1000 {
        return "\(durationMs)ms"
    }
    return String(format: "%.1fs", Double(durationMs) / 1000.0)
}

struct AssistantRunProgress: Equatable {
    var runID: String?
    var stages: [ExecutionActivityItem] = []
    var timeline: [LiveTimelineEntry] = []
    var liveStatus: RunLiveExecutionStatus?
    var textSurface: String?
    var status: String?

    var terminalStatus: String? {
        status.flatMap { ["error", "cancelled", "suspended"].contains($0) ? $0 : nil }
    }

    var runningTool: LiveTimelineEntry? {
        timeline.last { $0.kind == "tool" && $0.status == "running" }
    }

    var completedToolCount: Int {
        timeline.filter { $0.kind == "tool" && $0.status != "running" }.count
    }

    /// Resolves ordered human-readable marquee lines for the current active run.
    func liveDisplayLines(isAssistant: Bool, locale: Locale) -> [String] {
        var candidates: [String] = []
        if let liveStatus {
            let ambient = liveStatus.ambientText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let primary = isAssistant ? (ambient.isEmpty ? liveStatus.text : ambient) : liveStatus.text
            let cleanedPrimary = primary.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleanedPrimary.isEmpty {
                candidates.append(cleanedPrimary)
            }
            let hints = isAssistant ? (liveStatus.ambientHints ?? []) : (liveStatus.carouselHints ?? [])
            for hint in hints {
                let cleaned = hint.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    candidates.append(cleaned)
                }
            }
        }
        if candidates.isEmpty {
            let resolved = AppLocalization.string("正在思考…", locale: locale)
                .trimmingCharacters(in: CharacterSet(charactersIn: "….").union(.whitespacesAndNewlines))
            if !resolved.isEmpty {
                candidates.append(resolved)
            }
        }
        var seen = Set<String>()
        return candidates.filter { line in
            let key = line.lowercased()
            return seen.insert(key).inserted
        }
    }

    /// Builds a unified chronological timeline combining thinking/plan/narrator milestones and tool steps.
    func executionDrawerRows(isAssistant: Bool, maxRows: Int = 8) -> [LiveStepRow] {
        struct MutableGroup {
            let id: String
            let kind: String
            let rawTitle: String
            let target: String?
            var count: Int
            var hasRunning: Bool
            var lastStatus: String
            var lastDetail: String?
            var totalDurationMs: Int
            var hasDuration: Bool
        }
        var groups: [MutableGroup] = []
        for entry in timeline {
            if entry.isInternal { continue }
            let resolvedTitle = isAssistant
                ? (trimmedNonEmpty(entry.ambientLabel) ?? trimmedNonEmpty(entry.label))
                : trimmedNonEmpty(entry.label)
            guard let rawTitle = resolvedTitle else {
                continue
            }
            let target = (isAssistant || entry.kind != "tool") ? nil : trimmedNonEmpty(entry.target)
            let normalizedTitle = entry.kind == "milestone" ? stripZhOngoingPrefix(rawTitle) : rawTitle
            if let lastIndex = groups.indices.last {
                let prev = groups[lastIndex]
                let prevNormalized = prev.kind == "milestone" ? stripZhOngoingPrefix(prev.rawTitle) : prev.rawTitle
                if prev.kind == entry.kind && prevNormalized == normalizedTitle && prev.target == target {
                    if entry.kind == "tool" { groups[lastIndex].count += 1 }
                    if entry.status == "running" { groups[lastIndex].hasRunning = true }
                    groups[lastIndex].lastStatus = entry.status
                    if let detail = entry.detail { groups[lastIndex].lastDetail = detail }
                    if let durationMs = entry.durationMs {
                        groups[lastIndex].totalDurationMs += durationMs
                        groups[lastIndex].hasDuration = true
                    }
                    continue
                }
            }
            groups.append(MutableGroup(
                id: entry.id,
                kind: entry.kind,
                rawTitle: rawTitle,
                target: target,
                count: 1,
                hasRunning: entry.status == "running",
                lastStatus: entry.status,
                lastDetail: entry.detail,
                totalDurationMs: entry.durationMs ?? 0,
                hasDuration: entry.durationMs != nil
            ))
        }
        return groups.suffix(maxRows).map { group in
            let status: String = if group.hasRunning {
                "running"
            } else if group.lastStatus == "error" {
                "error"
            } else {
                "done"
            }
            let title = if group.kind == "milestone" && status != "running" {
                stripZhOngoingPrefix(group.rawTitle)
            } else {
                group.rawTitle
            }
            let meta: String?
            if isAssistant || group.kind != "tool" || status == "running" {
                meta = nil
            } else {
                var parts: [String] = []
                if status == "error", let detail = trimmedNonEmpty(group.lastDetail) {
                    parts.append(detail)
                }
                if group.hasDuration, let formatted = formatStepDurationMs(group.totalDurationMs) {
                    parts.append(formatted)
                }
                meta = parts.isEmpty ? nil : parts.joined(separator: " · ")
            }
            return LiveStepRow(
                id: group.id,
                kind: group.kind,
                title: title,
                target: group.target,
                count: group.count,
                meta: meta,
                status: status
            )
        }
    }

    mutating func begin(_ id: String) {
        if runID != id {
            self = Self(runID: id)
        }
    }

    mutating func apply(_ event: RunStreamEvent) {
        updatePresentation(from: event)
        switch event.name {
        case "tool_start":
            startTool(event)
        case "progress":
            if event.stage == "tool_update" {
                updateTool(event)
            }
        case "tool_end":
            finishTool(event)
        case "run_end", "error":
            finishRunningEntries(event)
        default:
            break
        }
    }

    private mutating func closeRunningMilestones() {
        for index in timeline.indices where timeline[index].kind == "milestone" && timeline[index].status == "running" {
            timeline[index].status = "done"
        }
    }

    private mutating func updatePresentation(from event: RunStreamEvent) {
        if let surface = event.textSurface, !surface.isEmpty {
            textSurface = surface
        }
        if let incomingStatus = event.liveStatus, liveStatus == nil || incomingStatus.seq >= (liveStatus?.seq ?? 0) {
            liveStatus = incomingStatus
            if let source = incomingStatus.source,
               milestoneLiveStatusSources.contains(source),
               let label = trimmedNonEmpty(incomingStatus.text)
            {
                let ambient = trimmedNonEmpty(incomingStatus.ambientText)
                closeRunningMilestones()
                if let lastIndex = timeline.indices.last,
                   timeline[lastIndex].kind == "milestone",
                   timeline[lastIndex].label == label,
                   timeline[lastIndex].ambientLabel == ambient
                {
                    timeline[lastIndex].status = "running"
                } else {
                    timeline.append(.init(
                        id: "ms:\(incomingStatus.seq)",
                        kind: "milestone",
                        label: label,
                        ambientLabel: ambient,
                        status: "running"
                    ))
                    if timeline.count > 120 {
                        timeline.removeFirst(timeline.count - 120)
                    }
                }
            }
        }
    }

    private mutating func startTool(_ event: RunStreamEvent) {
        guard let callID = event.toolCallId else { return }
        closeRunningMilestones()
        let activity = event.toolActivity
        if let index = timeline.firstIndex(where: { $0.kind == "tool" && $0.id == callID }) {
            if let label = activity?.label { timeline[index].label = label }
            if let ambientLabel = activity?.ambientLabel { timeline[index].ambientLabel = ambientLabel }
            if let target = activity?.target { timeline[index].target = target }
            if activity?.isInternal == true { timeline[index].isInternal = true }
            timeline[index].status = "running"
        } else {
            timeline.append(.init(
                id: callID,
                kind: "tool",
                label: activity?.label,
                ambientLabel: activity?.ambientLabel,
                target: activity?.target,
                isInternal: activity?.isInternal == true,
                status: "running"
            ))
            if timeline.count > 120 {
                timeline.removeFirst(timeline.count - 120)
            }
        }
    }

    private mutating func updateTool(_ event: RunStreamEvent) {
        guard let callID = event.toolCallId,
              let index = timeline.firstIndex(where: { $0.kind == "tool" && $0.id == callID }),
              let activity = event.toolActivity
        else { return }
        if let label = activity.label { timeline[index].label = label }
        if let ambientLabel = activity.ambientLabel { timeline[index].ambientLabel = ambientLabel }
        if let target = activity.target { timeline[index].target = target }
        if activity.isInternal == true { timeline[index].isInternal = true }
    }

    private mutating func finishTool(_ event: RunStreamEvent) {
        let nextStatus = event.status == "error" ? "error" : "done"
        let activity = event.toolActivity
        let index: Int? = if let callID = event.toolCallId {
            timeline.firstIndex(where: { $0.kind == "tool" && $0.id == callID })
        } else {
            timeline.lastIndex(where: { $0.kind == "tool" && $0.status == "running" })
        }
        guard let index else { return }
        if let label = activity?.label { timeline[index].label = label }
        if let ambientLabel = activity?.ambientLabel { timeline[index].ambientLabel = ambientLabel }
        if let target = activity?.target { timeline[index].target = target }
        if let detail = activity?.detail { timeline[index].detail = detail }
        if let durationMs = activity?.durationMs { timeline[index].durationMs = durationMs }
        if activity?.isInternal == true { timeline[index].isInternal = true }
        timeline[index].status = nextStatus
    }

    private mutating func finishRunningEntries(_ event: RunStreamEvent) {
        for index in timeline.indices where timeline[index].status == "running" {
            timeline[index].status = event.name == "error" ? "error" : "done"
        }
    }

    mutating func record(id: String, text: String) {
        let title = String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(160))
        guard !title.isEmpty, !stages.contains(where: { $0.id == id }) else { return }
        stages.append(.init(id: id, title: title, status: "done"))
        let entryID = "narration:\(id)"
        if !timeline.contains(where: { $0.id == entryID }) {
            closeRunningMilestones()
            timeline.append(.init(id: entryID, kind: "milestone", label: title, status: "done"))
            if timeline.count > 120 {
                timeline.removeFirst(timeline.count - 120)
            }
        }
    }

    mutating func restore(_ messages: [WireMessage]) {
        guard let runID else { return }
        let live = stages
        stages = []
        for message in messages where message.role == "assistant" && message.turnId == runID {
            guard let id = message.id ?? message.messageId,
                  case let .blocks(blocks) = message.rawContent ?? message.content else { continue }
            for block in blocks where block.type == "text" && block.presentation == "narration" {
                record(id: block.segmentId ?? id, text: block.text ?? "")
            }
        }
        for stage in live {
            record(id: stage.id, text: stage.title)
        }
    }

    func visibleStages(answerStarted: Bool) -> [ExecutionActivityItem] {
        if status == "success" || status == "completed" || (answerStarted && terminalStatus == nil) {
            return []
        }
        return stages
    }
}
