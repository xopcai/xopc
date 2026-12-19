import Foundation

@MainActor final class ChatStreamBuffer {
    private final class Pending {
        var base: TimelineMessage
        let prefixLength: Int
        var suffix = ""
        var length: Int {
            prefixLength + suffix.utf16.count
        }

        init(_ base: TimelineMessage) {
            self.base = base
            prefixLength = base.text.utf16.count
        }
    }

    private var pending: [String: Pending] = [:]
    private var order: [String] = []
    private var liveIDs: Set<String> = []
    private var narrations: Set<String> = []

    func reset() {
        pending = [:]; order = []; liveIDs = []; narrations = []
    }

    func containsLive(_ id: String) -> Bool {
        liveIDs.contains(id)
    }

    func confirm(_ ids: Set<String>) {
        liveIDs.subtract(ids)
    }

    /// Compact history uses row IDs even when the live answer had a stream ID.
    func confirmSavedReplies(_ saved: [TimelineMessage], visible: [TimelineMessage]) {
        guard !liveIDs.isEmpty else { return }
        let combinedTextByTurn: [String: String] = Dictionary(
            grouping: visible.filter {
                liveIDs.contains($0.id) && !$0.isPending && $0.role == "assistant" && !($0.turnId ?? "").isEmpty && !$0.text.isEmpty
            },
            by: { $0.turnId ?? "" }
        ).mapValues { parts in
            parts.map(\.text).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        for message in visible where liveIDs.contains(message.id) && !message.isPending {
            guard message.role == "assistant", let turn = message.turnId, !turn.isEmpty,
                  message.a2uiSurfaces.isEmpty, message.chatPreviews.isEmpty, message.mcpAppSurfaces.isEmpty else { continue }
            let trimmed = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let combined = combinedTextByTurn[turn]
            if saved.contains(where: {
                guard $0.role == "assistant", $0.turnId == turn, !$0.isPending else { return false }
                let savedTrimmed = $0.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return savedTrimmed == trimmed || (combined != nil && savedTrimmed == combined)
            }) {
                liveIDs.remove(message.id)
            }
        }
    }

    func closeNarration(_ id: String) {
        narrations.insert(id); liveIDs.remove(id)
    }

    func append(_ event: RunStreamEvent, runID: String, visible: [TimelineMessage], conversationSurface: Bool = false) -> String {
        guard let delta = event.delta, !delta.isEmpty else { return "replay" }
        let id = event.messageId ?? runID
        if narrations.contains(id) {
            return "replay"
        }
        let isConversation = conversationSurface || event.textSurface == "conversation"
        let retained = pending[id]
        let displayed = visible.last?.id == id ? visible.last : visible.last { $0.id == id }
        if displayed?.isPending == false {
            return "replay"
        }
        // Neither a buffered delta nor an already displayed row needs a new timestamp.
        let base = retained?.base ?? displayed ?? TimelineMessage(
            id: id, role: "assistant", text: "", isPending: true, answerConfirmed: false,
            conversationSurface: isConversation, turnId: runID,
            timestampMs: max(Int64(Date().timeIntervalSince1970 * 1000), visible.lazy.compactMap(\.timestampMs).max() ?? 0)
        )
        let next = retained ?? Pending(base)
        let offset = event.offset ?? next.length
        guard offset >= 0, offset <= next.length else { liveIDs.insert(id); return "gap" }
        let overlap = min(next.length - offset, delta.utf16.count)
        if overlap > 0 {
            let prefixCount = max(0, min(overlap, next.prefixLength - offset))
            if prefixCount > 0, !next.base.text.utf16.dropFirst(offset).prefix(prefixCount)
                .elementsEqual(delta.utf16.prefix(prefixCount))
            {
                return "gap"
            }
            if overlap > prefixCount, !next.suffix.utf16.dropFirst(max(0, offset - next.prefixLength))
                .prefix(overlap - prefixCount).elementsEqual(delta.utf16.dropFirst(prefixCount).prefix(overlap - prefixCount))
            {
                return "gap"
            }
        }
        guard overlap < delta.utf16.count else { return "replay" }
        if isConversation {
            next.base.conversationSurface = true
        }
        next.suffix.append(overlap == 0 ? delta : String(decoding: delta.utf16.dropFirst(overlap), as: UTF16.self))
        if retained == nil {
            order.append(id)
        }
        pending[id] = next; liveIDs.insert(id)
        return displayed == nil && retained == nil ? "first" : "accepted"
    }

    func drain(_ visible: [TimelineMessage]) -> [TimelineMessage] {
        var rows = visible
        drain(into: &rows)
        return rows
    }

    var hasPending: Bool {
        !order.isEmpty
    }

    func drain(into rows: inout [TimelineMessage]) {
        guard hasPending else { return }
        for id in order {
            guard let next = pending[id] else { continue }
            if let index = rows.lastIndex(where: { $0.id == id }) {
                rows[index].text = next.base.text + next.suffix
                if next.base.conversationSurface {
                    rows[index].conversationSurface = true
                }
            } else {
                var row = next.base; row.text = next.base.text + next.suffix; rows.append(row)
            }
        }
        pending.removeAll(keepingCapacity: true)
        order.removeAll(keepingCapacity: true)
    }

    func finish(_ visible: [TimelineMessage]) -> [TimelineMessage] {
        visible.map { message in
            guard liveIDs.contains(message.id) else { return message }
            var finished = message; finished.isPending = false; return finished
        }
    }
}

/// Smooths uneven LLM/network delta bursts into a steady, grapheme-safe reveal cadence.
struct AdaptiveStreamPacer: Sendable {
    static let snapshotBypassThreshold = 240
    static let openingRevealChars = 4

    private(set) var targetCount: Int
    private var lastArrivalMs: Double?
    private var lastDrainMs: Double?
    private var arrivalRate: Double = 36
    private var outputRate: Double = 36
    private var carry: Double = 0

    init(initialCount: Int = 0) {
        targetCount = max(0, initialCount)
    }

    mutating func reset(to count: Int) {
        targetCount = max(0, count)
        lastArrivalMs = nil
        lastDrainMs = nil
        arrivalRate = 36
        outputRate = 36
        carry = 0
    }

    mutating func observe(targetCount nextCount: Int, nowMs: Double) {
        let clamped = max(0, nextCount)
        if clamped < targetCount {
            reset(to: clamped)
            return
        }
        let added = clamped - targetCount
        guard added > 0 else { return }
        if let previousArrival = lastArrivalMs {
            let elapsedMs = max(16.0, nowMs - previousArrival)
            // Clamp extreme burst spikes so one coalesced packet never causes a sudden full pop.
            let sample = min(360.0, Double(added) * 1000.0 / elapsedMs)
            arrivalRate = max(20.0, arrivalRate * 0.85 + sample * 0.15)
        }
        targetCount = clamped
        lastArrivalMs = nowMs
        if lastDrainMs == nil {
            lastDrainMs = nowMs
        }
    }

    mutating func nextCount(displayedCount: Int, targetCount nextTarget: Int, nowMs: Double, streamEnded: Bool) -> Int {
        let target = max(0, nextTarget)
        let displayed = max(0, min(displayedCount, target))
        let backlog = target - displayed
        guard backlog > 0 else {
            lastDrainMs = nil
            carry = 0
            return target
        }

        let rawElapsed = lastDrainMs.map { nowMs - $0 } ?? 24.0
        // Cap elapsed time so idle pauses between token bursts always resume gently.
        let elapsedMs = rawElapsed > 80.0 ? 24.0 : min(48.0, max(12.0, rawElapsed))
        lastDrainMs = nowMs

        let targetRate: Double = if streamEnded {
            max(56.0, arrivalRate * 1.25, Double(backlog) / 0.22)
        } else {
            max(32.0, arrivalRate, Double(backlog) / 0.36)
        }
        let tauMs = streamEnded ? 70.0 : 120.0
        outputRate += (targetRate - outputRate) * (1.0 - exp(-elapsedMs / tauMs))

        let credit = carry + outputRate * (elapsedMs / 1000.0)
        var step = Int(floor(credit))
        if step < 1, elapsedMs >= 24.0 {
            step = 1
        }
        let next = min(target, displayed + step)
        carry = max(0.0, credit - Double(next - displayed))
        if next >= target {
            lastDrainMs = nil
            carry = 0
        }
        return next
    }

    static func initialDisplayCount(for totalCount: Int, isPending: Bool, conversationSurface: Bool, revealAnswer: Bool) -> Int {
        guard totalCount > 0 else { return 0 }
        if isPending, conversationSurface {
            return totalCount > snapshotBypassThreshold ? totalCount : min(totalCount, openingRevealChars)
        }
        if revealAnswer {
            return min(totalCount, openingRevealChars)
        }
        return totalCount
    }

    static func commitIntervalMs(for text: String) -> Int {
        let tail = text.count > 4096 ? String(text.suffix(4096)) : text
        var fenceCount = 0
        var hasTableSeparator = false
        for line in tail.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fenceCount += 1
            } else if !hasTableSeparator, trimmed.contains("|"), trimmed.contains("---"),
                      trimmed.allSatisfy({ $0 == "|" || $0 == "-" || $0 == ":" || $0 == " " || $0 == "\t" })
            {
                hasTableSeparator = true
            }
        }
        if hasTableSeparator {
            return 56
        }
        if fenceCount % 2 == 1 || text.count >= 4096 {
            return 40
        }
        return 24
    }
}
