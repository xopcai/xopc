import Foundation

struct RealtimeVoiceFirstAudioTiming: Sendable {
    private struct Reply: Sendable {
        let stoppedAt: Double?
        var received = false
        var buffered = false
    }

    private var stoppedAt: Double?
    private var replies: [String: Reply] = [:]

    mutating func speechStarted() {
        stoppedAt = nil
    }

    mutating func speechStopped(_ now: Double) {
        stoppedAt = now
    }

    mutating func created(_ id: String) {
        guard !id.isEmpty, replies[id] == nil else { return }
        replies[id] = Reply(stoppedAt: stoppedAt)
        stoppedAt = nil
    }

    mutating func received(_ id: String, now: Double) -> Double? {
        guard var reply = replies[id], !reply.received else { return nil }
        reply.received = true
        replies[id] = reply
        return reply.stoppedAt.map { max(0, now - $0) }
    }

    mutating func buffered(_ id: String, now: Double) -> Double? {
        guard var reply = replies[id], reply.received, !reply.buffered else { return nil }
        reply.buffered = true
        replies[id] = reply
        return reply.stoppedAt.map { max(0, now - $0) }
    }

    mutating func finish(_ id: String) {
        replies.removeValue(forKey: id)
    }

    mutating func reset() {
        stoppedAt = nil; replies.removeAll()
    }
}

enum RealtimeVoiceReplyDisposition: Equatable, Sendable {
    case start
    case deferReply
    case reject

    static func resolve(
        activeID: String,
        activeDone: Bool,
        incomingID: String,
        pendingID: String = ""
    ) -> Self {
        if !pendingID.isEmpty, incomingID != pendingID {
            return .reject
        }
        if incomingID.isEmpty || activeID.isEmpty || incomingID == activeID {
            return .start
        }
        if activeDone {
            return .deferReply
        }
        return .reject
    }
}

/// Queues a single subsequent reply in wire order while the active response drains audio playback.
struct RealtimeVoiceDeferredReplies<Item: Sendable>: Sendable {
    static var maxItems: Int {
        1024
    }

    static var maxBytes: Int {
        512 * 1024
    }

    private(set) var responseID = ""
    private var entries: [Item] = []
    private var byteCount = 0

    var isEmpty: Bool {
        entries.isEmpty
    }

    mutating func begin(_ responseID: String) {
        self.responseID = responseID
    }

    @discardableResult
    mutating func append(_ item: Item, byteSize: Int) -> Bool {
        guard byteSize >= 0, entries.count < Self.maxItems, byteCount + byteSize <= Self.maxBytes else {
            return false
        }
        entries.append(item)
        byteCount += byteSize
        return true
    }

    mutating func takeAll() -> [Item] {
        let taken = entries
        reset()
        return taken
    }

    mutating func reset() {
        responseID = ""
        entries.removeAll()
        byteCount = 0
    }
}
