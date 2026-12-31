import Foundation

enum DeviceRunStreamError: Error {
    case disconnected
}

struct DeviceRunSubscriptions: Sendable {
    typealias Continuation = AsyncThrowingStream<RunStreamEvent, Error>.Continuation

    private struct Observer: Sendable {
        var committedSequence: Int
        var deliveredSequence: Int
        let ownerGeneration: Int
        let manualCommit: Bool
        let conversationID: String?
        let continuation: Continuation
    }

    private var topics: [String: [UUID: Observer]] = [:]
    private(set) var cursorRegistry = TopicCursorRegistry()
    private var nextObserverGeneration = 0

    mutating func add(
        _ topic: String,
        id: UUID,
        after sequence: Int,
        conversationID: String? = nil,
        continuation: Continuation
    ) -> Int {
        addObserver(
            topic,
            id: id,
            after: sequence,
            conversationID: conversationID,
            manualCommit: false,
            continuation: continuation
        ).afterSeq
    }

    mutating func addObserver(
        _ topic: String,
        id: UUID,
        after sequence: Int,
        conversationID: String? = nil,
        manualCommit: Bool = true,
        hasCachedData: Bool = false,
        continuation: Continuation
    ) -> (afterSeq: Int, ownerGeneration: Int) {
        nextObserverGeneration += 1
        let observerGen = nextObserverGeneration
        if topics[topic] == nil || topics[topic]?.isEmpty == true {
            _ = cursorRegistry.claimOwner(topic: topic, initialCursor: sequence, hasCachedData: hasCachedData)
        }
        topics[topic, default: [:]][id] = Observer(
            committedSequence: sequence,
            deliveredSequence: sequence,
            ownerGeneration: observerGen,
            manualCommit: manualCommit,
            conversationID: conversationID,
            continuation: continuation
        )
        let afterSeq = topics[topic]?.values.map(\.committedSequence).min() ?? sequence
        return (afterSeq, observerGen)
    }

    @discardableResult
    mutating func commitCursor(
        _ topic: String,
        id: UUID,
        ownerGeneration: Int,
        sequence: Int
    ) -> Bool {
        guard var observers = topics[topic],
              var observer = observers[id],
              observer.ownerGeneration == ownerGeneration,
              sequence > observer.committedSequence
        else {
            return false
        }
        observer.committedSequence = sequence
        observer.deliveredSequence = max(observer.deliveredSequence, sequence)
        observers[id] = observer
        topics[topic] = observers

        let topicOwner = cursorRegistry.snapshot(for: topic).ownerGeneration
        if topicOwner > 0 {
            cursorRegistry.commit(topic: topic, sequence: sequence, ownerGeneration: topicOwner)
        }
        return true
    }

    mutating func remove(_ topic: String, id: UUID) -> Bool {
        guard topics[topic]?.removeValue(forKey: id) != nil, topics[topic]?.isEmpty == true else { return false }
        topics.removeValue(forKey: topic)
        let topicOwner = cursorRegistry.snapshot(for: topic).ownerGeneration
        if topicOwner > 0 {
            cursorRegistry.releaseOwner(topic: topic, ownerGeneration: topicOwner)
        }
        return true
    }

    mutating func finishAll(throwing error: Error) {
        for topic in Array(topics.keys) {
            finish(topic, throwing: error)
        }
        cursorRegistry.markAllDisconnected()
    }

    func syncState(for topic: String) -> SubscriptionSyncState {
        cursorRegistry.syncState(for: topic)
    }

    func committedCursor(for topic: String, id: UUID) -> Int? {
        topics[topic]?[id]?.committedSequence
    }

    func topicCursor(for topic: String) -> Int {
        cursorRegistry.cursor(for: topic)
    }

    func topicSnapshot(for topic: String) -> TopicCursorEntry {
        cursorRegistry.snapshot(for: topic)
    }

    func allTopicSnapshots() -> [String: TopicCursorEntry] {
        cursorRegistry.allSnapshots()
    }

    func helloSubscriptions() -> [[String: Any]] {
        let activeTopics = topics.keys.sorted()
        return activeTopics.map { topic in
            let afterSeq = topics[topic]?.values.map(\.committedSequence).min()
                ?? cursorRegistry.cursor(for: topic)
            var item: [String: Any] = ["topic": topic, "view": "compact"]
            if afterSeq > 0 {
                item["afterSeq"] = afterSeq
            }
            return item
        }
    }

    mutating func receive(_ raw: [String: Any], data: Data) throws -> String? {
        guard let payload = raw["payload"] as? [String: Any] else { return nil }
        let kind = raw["kind"] as? String
        if kind == "realtime.error" {
            handleErrorFrame(payload)
            return nil
        }
        guard let topic = payload["topic"] as? String, let observers = topics[topic] else { return nil }
        switch kind {
        case "realtime.subscribed":
            handleSubscribedFrame(topic: topic, payload: payload, observers: observers)
            return nil
        case "realtime.gap":
            let gapMessage = "实时事件中断，正在恢复历史记录"
            cursorRegistry.markGap(topic: topic, hasCachedData: cursorRegistry.cursor(for: topic) > 0, error: gapMessage)
            finish(topic, throwing: GatewayClientError.server(gapMessage))
            return topic
        case "realtime.event":
            return try handleEventFrame(topic: topic, data: data)
        default:
            return nil
        }
    }

    private mutating func handleErrorFrame(_ payload: [String: Any]) {
        let code = payload["code"] as? String
        let message = payload["message"] as? String ?? "实时连接发生错误"
        let errorTopic = (payload["topic"] as? String) ?? Self.extractTopic(fromErrorMessage: message)
        if let errorTopic, topics[errorTopic] != nil {
            cursorRegistry.markError(
                topic: errorTopic,
                hasCachedData: cursorRegistry.cursor(for: errorTopic) > 0,
                error: message
            )
            finish(errorTopic, throwing: GatewayClientError.server(message))
            return
        }
        let targetTopics = Array(topics.keys)
        for activeTopic in targetTopics {
            cursorRegistry.markError(
                topic: activeTopic,
                hasCachedData: cursorRegistry.cursor(for: activeTopic) > 0,
                error: message
            )
        }
        if code == "FORBIDDEN_TOPIC" || code == "TOO_MANY_SUBSCRIPTIONS" {
            for activeTopic in targetTopics {
                finish(activeTopic, throwing: GatewayClientError.server(message))
            }
            return
        }
        finishAll(throwing: GatewayClientError.server(message))
    }

    private mutating func handleSubscribedFrame(
        topic: String,
        payload: [String: Any],
        observers: [UUID: Observer]
    ) {
        cursorRegistry.markSubscribed(topic: topic, cursor: payload["cursor"] as? Int)
        guard topic == "sessions" || topic.hasPrefix("session:") else { return }
        let subscribed = RunStreamEvent(
            name: "realtime.subscribed", sequence: 0, messageId: nil, delta: nil,
            offset: nil, status: nil, errorMessage: nil, toolName: nil, stage: nil
        )
        for observer in observers.values {
            observer.continuation.yield(subscribed)
        }
    }

    private mutating func handleEventFrame(topic: String, data: Data) throws -> String? {
        let decoded = try JSONDecoder().decode(RealtimeServerFrame.self, from: data)
        guard let event = decoded.runEvent else { return nil }
        if topic == "sessions" {
            publishSessionEvent(event, conversationID: decoded.payload.data?.conversationId)
            return nil
        }
        if topic == "gateway" {
            publish(event, to: "gateway")
            return nil
        }
        publish(event, to: topic)
        guard event.isTerminal else { return nil }
        finish(topic, throwing: nil)
        return topic
    }

    private mutating func publish(
        _ event: RunStreamEvent,
        to topic: String,
        conversationID: String? = nil,
        globalSessionsOnly: Bool = false
    ) {
        guard var observers = topics[topic] else { return }
        let topicOwner = cursorRegistry.snapshot(for: topic).ownerGeneration
        for (id, observer) in observers where observer.deliveredSequence < event.sequence {
            if globalSessionsOnly {
                if observer.conversationID != nil {
                    continue
                }
            } else if let conversationID, observer.conversationID != conversationID {
                continue
            }
            guard case .enqueued = observer.continuation.yield(event) else {
                continue
            }
            observers[id]?.deliveredSequence = event.sequence
            if !observer.manualCommit {
                observers[id]?.committedSequence = event.sequence
                if topicOwner > 0 {
                    cursorRegistry.commit(topic: topic, sequence: event.sequence, ownerGeneration: topicOwner)
                }
            }
        }
        topics[topic] = observers
    }

    private mutating func finish(_ topic: String, throwing error: Error?) {
        guard let observers = topics.removeValue(forKey: topic) else { return }
        for observer in observers.values {
            observer.continuation.finish(throwing: error)
        }
    }
}

private extension DeviceRunSubscriptions {
    static func extractTopic(fromErrorMessage message: String) -> String? {
        let prefix = "Topic is not available: "
        guard message.hasPrefix(prefix) else { return nil }
        let candidate = String(message.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        return candidate.isEmpty ? nil : candidate
    }
}

private extension DeviceRunSubscriptions {
    private mutating func publishSessionEvent(_ event: RunStreamEvent, conversationID: String?) {
        if event.name == "run.started" || event.name == "run.completed" {
            publish(event, to: "sessions", globalSessionsOnly: true)
            if let conversationID {
                publish(event, to: "sessions", conversationID: conversationID)
            }
            return
        }
        if [
            "session.unread.updated",
            "session.updated",
            "session.created",
            "session.deleted",
            "project.updated",
            "spaces.layout.updated",
            "browser.live.updated"
        ].contains(event.name)
            || event.name.hasPrefix("local_app.")
        {
            publish(event, to: "sessions", conversationID: nil, globalSessionsOnly: true)
            return
        }
        guard let conversationID,
              ["session.task-result", "session.agent-reaction", "session.agent-reaction.preference",
               "session.next-turn-suggestion.changed", "session.schedule.updated"].contains(event.name)
        else { return }
        publish(event, to: "sessions", conversationID: conversationID)
    }
}
