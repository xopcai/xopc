import Foundation

struct ConnectionProbeRunner: Sendable {
    let nowMs: @Sendable () -> Int64
    let sleepMs: @Sendable (Int64) async throws -> Void
    let sendPing: @Sendable () async throws -> Void
    let waitForPong: @Sendable () async throws -> Void
    let inboundFrameCount: @Sendable () async -> Int
    let checkHost: @Sendable () async -> Bool

    init(
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        sleepMs: @escaping @Sendable (Int64) async throws -> Void = { milliseconds in
            try await Task.sleep(for: .milliseconds(max(0, milliseconds)))
        },
        sendPing: @escaping @Sendable () async throws -> Void,
        waitForPong: @escaping @Sendable () async throws -> Void,
        inboundFrameCount: @escaping @Sendable () async -> Int,
        checkHost: @escaping @Sendable () async -> Bool
    ) {
        self.nowMs = nowMs
        self.sleepMs = sleepMs
        self.sendPing = sendPing
        self.waitForPong = waitForPong
        self.inboundFrameCount = inboundFrameCount
        self.checkHost = checkHost
    }

    func run(plan: ProbePlan) async -> ProbeOutcome {
        var toleratesMiss = plan.toleratesMiss
        while !Task.isCancelled {
            let outcome = await runSingleAttempt(plan: plan)
            if outcome == .timedOut, toleratesMiss {
                toleratesMiss = false
                continue
            }
            return outcome
        }
        return .failed
    }

    private enum AttemptEvent: Sendable {
        case pingFailed
        case pongReceived
        case frameReceived
        case silentDetected
        case timedOut
    }

    private func runSingleAttempt(plan: ProbePlan) async -> ProbeOutcome {
        // An immediate response can arrive while the asynchronous send is still returning.
        let framesAtStart = await inboundFrameCount()
        let startedAt = nowMs()
        return await withTaskGroup(of: AttemptEvent.self) { group in
            group.addTask {
                do {
                    try Task.checkCancellation()
                    try await sendPing()
                    if await inboundFrameCount() > framesAtStart {
                        return .frameReceived
                    }
                    try await waitForPong()
                    return .pongReceived
                } catch {
                    return .pingFailed
                }
            }
            group.addTask {
                await monitorInboundFrames(framesAtStart: framesAtStart)
            }
            group.addTask {
                try? await sleepMs(plan.timeoutMs)
                return .timedOut
            }
            if let silentAfter = plan.silentCheckAfterMs {
                group.addTask {
                    await monitorSilentSocket(
                        startedAt: startedAt,
                        checkAfterMs: silentAfter,
                        recheckEveryMs: plan.silentRecheckEveryMs,
                        remoteFloorMs: plan.remoteSilentFloorMs
                    )
                }
            }

            while let event = await group.next() {
                group.cancelAll()
                switch event {
                case .pongReceived, .frameReceived:
                    return .alive
                case .silentDetected:
                    return .silent
                case .pingFailed:
                    return .failed
                case .timedOut:
                    return plan.isLongResume ? .silent : .timedOut
                }
            }
            return .failed
        }
    }

    private func monitorInboundFrames(framesAtStart: Int) async -> AttemptEvent {
        while !Task.isCancelled {
            do {
                try await sleepMs(ProbePlan.frameCheckEveryMs)
                try Task.checkCancellation()
            } catch {
                return .timedOut
            }
            if await inboundFrameCount() > framesAtStart {
                return .frameReceived
            }
        }
        return .timedOut
    }

    private func monitorSilentSocket(
        startedAt: Int64,
        checkAfterMs: Int64,
        recheckEveryMs: Int64,
        remoteFloorMs: Int64?
    ) async -> AttemptEvent {
        do {
            try await sleepMs(checkAfterMs)
            try Task.checkCancellation()
            let framesBefore = await inboundFrameCount()
            while !Task.isCancelled {
                if await checkHost() {
                    if let remoteFloorMs {
                        let remaining = remoteFloorMs - (nowMs() - startedAt)
                        if remaining > 0 {
                            try await sleepMs(remaining)
                            try Task.checkCancellation()
                        }
                    }
                    let framesNow = await inboundFrameCount()
                    if framesNow == framesBefore {
                        return .silentDetected
                    }
                    return .frameReceived
                }
                // Host check failure never tears down a healthy socket.
                try await sleepMs(recheckEveryMs)
            }
        } catch {
            return .timedOut
        }
        return .timedOut
    }
}

struct TopicCursorEntry: Equatable, Sendable {
    var cursor: Int
    var syncState: SubscriptionSyncState
    var ownerGeneration: Int
    var error: String?

    init(
        cursor: Int = 0,
        syncState: SubscriptionSyncState = .empty,
        ownerGeneration: Int = 0,
        error: String? = nil
    ) {
        self.cursor = cursor
        self.syncState = syncState
        self.ownerGeneration = ownerGeneration
        self.error = error
    }
}

struct TopicCursorRegistry: Sendable {
    private var entries: [String: TopicCursorEntry] = [:]
    private var nextGeneration: Int = 0

    @discardableResult
    mutating func claimOwner(topic: String, initialCursor: Int? = nil, hasCachedData: Bool = false) -> Int {
        nextGeneration += 1
        let ownerGeneration = nextGeneration
        var entry = entries[topic] ?? TopicCursorEntry(
            cursor: initialCursor ?? 0,
            syncState: hasCachedData ? .cached : .empty,
            ownerGeneration: ownerGeneration,
            error: nil
        )
        if let initialCursor, initialCursor > entry.cursor {
            entry.cursor = initialCursor
        }
        entry.ownerGeneration = ownerGeneration
        entry.syncState = .synchronizing
        entry.error = nil
        entries[topic] = entry
        return ownerGeneration
    }

    @discardableResult
    mutating func markSubscribed(topic: String, cursor: Int? = nil, ownerGeneration: Int? = nil) -> Bool {
        guard var entry = entries[topic] else { return false }
        if let ownerGeneration, entry.ownerGeneration != ownerGeneration {
            return false
        }
        if let cursor, cursor > entry.cursor {
            entry.cursor = cursor
        }
        entry.syncState = .live
        entry.error = nil
        entries[topic] = entry
        return true
    }

    @discardableResult
    mutating func markGap(
        topic: String,
        hasCachedData: Bool,
        ownerGeneration: Int? = nil,
        error: String? = nil
    ) -> Bool {
        guard var entry = entries[topic] else { return false }
        if let ownerGeneration, entry.ownerGeneration != ownerGeneration {
            return false
        }
        entry.syncState = (hasCachedData || entry.cursor > 0) ? .cached : .empty
        entry.error = error
        entries[topic] = entry
        return true
    }

    @discardableResult
    mutating func markError(
        topic: String,
        hasCachedData: Bool,
        ownerGeneration: Int? = nil,
        error: String
    ) -> Bool {
        guard var entry = entries[topic] else { return false }
        if let ownerGeneration, entry.ownerGeneration != ownerGeneration {
            return false
        }
        entry.syncState = (hasCachedData || entry.cursor > 0) ? .cached : .empty
        entry.error = error
        entries[topic] = entry
        return true
    }

    mutating func markDisconnected(topic: String, hasCachedData: Bool = false) {
        guard var entry = entries[topic] else { return }
        entry.syncState = (hasCachedData || entry.cursor > 0) ? .cached : .empty
        entries[topic] = entry
    }

    mutating func markAllDisconnected() {
        for topic in entries.keys {
            markDisconnected(topic: topic)
        }
    }

    func canCommit(topic: String, sequence: Int, ownerGeneration: Int) -> Bool {
        guard let entry = entries[topic] else { return false }
        return entry.ownerGeneration == ownerGeneration && sequence > entry.cursor
    }

    @discardableResult
    mutating func commit(topic: String, sequence: Int, ownerGeneration: Int) -> Bool {
        guard var entry = entries[topic],
              entry.ownerGeneration == ownerGeneration,
              sequence > entry.cursor
        else {
            return false
        }
        entry.cursor = sequence
        entries[topic] = entry
        return true
    }

    mutating func releaseOwner(topic: String, ownerGeneration: Int, hasCachedData: Bool = false) {
        guard var entry = entries[topic], entry.ownerGeneration == ownerGeneration else { return }
        entry.ownerGeneration = 0
        entry.syncState = (hasCachedData || entry.cursor > 0) ? .cached : .empty
        entries[topic] = entry
    }

    func snapshot(for topic: String) -> TopicCursorEntry {
        entries[topic] ?? TopicCursorEntry()
    }

    func syncState(for topic: String) -> SubscriptionSyncState {
        entries[topic]?.syncState ?? .empty
    }

    func cursor(for topic: String) -> Int {
        entries[topic]?.cursor ?? 0
    }

    func allSnapshots() -> [String: TopicCursorEntry] {
        entries
    }
}
