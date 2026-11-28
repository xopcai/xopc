import Foundation
import Testing
@testable import XopcMobile

struct SubscriptionCursorTests {
    // MARK: - 4. Transport vs Subscription Sync State Separation

    @Test func subscriptionSyncStateSeparatesRunAndSessionsFromTransportAndHandlesErrors() throws {
        var subscriptions = DeviceRunSubscriptions()
        let runStream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let sessionsStream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let forbiddenStream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()

        _ = subscriptions.addObserver("run:r1", id: UUID(), after: 0, manualCommit: true, continuation: runStream.continuation)
        #expect(subscriptions.syncState(for: "run:r1") == .synchronizing)

        _ = subscriptions.addObserver(
            "sessions", id: UUID(), after: 0, conversationID: "conv-1", manualCommit: false, continuation: sessionsStream.continuation
        )
        #expect(subscriptions.syncState(for: "sessions") == .synchronizing)

        let runSubFrame: [String: Any] = ["kind": "realtime.subscribed", "payload": ["topic": "run:r1", "cursor": 4]]
        let runSubTopic = try subscriptions.receive(runSubFrame, data: Data())
        #expect(runSubTopic == nil)
        #expect(subscriptions.syncState(for: "run:r1") == .live)
        #expect(subscriptions.topicCursor(for: "run:r1") == 4)

        let sessSubFrame: [String: Any] = ["kind": "realtime.subscribed", "payload": ["topic": "sessions", "cursor": 2]]
        let sessSubTopic = try subscriptions.receive(sessSubFrame, data: Data())
        #expect(sessSubTopic == nil)
        #expect(subscriptions.syncState(for: "sessions") == .live)

        _ = subscriptions.addObserver("run:forbidden", id: UUID(), after: 0, manualCommit: true, continuation: forbiddenStream.continuation)
        #expect(subscriptions.syncState(for: "run:forbidden") == .synchronizing)
        let errFrame: [String: Any] = [
            "kind": "realtime.error",
            "payload": ["code": "FORBIDDEN_TOPIC", "message": "Topic is not available: run:forbidden"]
        ]
        let errTopic = try subscriptions.receive(errFrame, data: Data())
        #expect(errTopic == nil)
        #expect(subscriptions.syncState(for: "run:forbidden") == .empty)
        #expect(subscriptions.topicSnapshot(for: "run:forbidden").error == "Topic is not available: run:forbidden")
        #expect(subscriptions.syncState(for: "run:r1") == .live)
        #expect(subscriptions.syncState(for: "sessions") == .live)

        let gapFrame: [String: Any] = ["kind": "realtime.gap", "payload": ["topic": "run:r1"]]
        let gapTopic = try subscriptions.receive(gapFrame, data: Data())
        #expect(gapTopic == "run:r1")
        #expect(subscriptions.syncState(for: "run:r1") == .cached)
        #expect(subscriptions.syncState(for: "sessions") == .live)
    }

    // MARK: - 5. Atomic Cursor Commit

    @Test func topicCursorRegistryCommitsOnlyForActiveOwnerGeneration() {
        var registry = TopicCursorRegistry()
        let owner1 = registry.claimOwner(topic: "run:1", initialCursor: 2)
        #expect(registry.syncState(for: "run:1") == .synchronizing)
        let committed1 = registry.commit(topic: "run:1", sequence: 5, ownerGeneration: owner1)
        #expect(committed1)
        #expect(registry.cursor(for: "run:1") == 5)

        let committedLower = registry.commit(topic: "run:1", sequence: 4, ownerGeneration: owner1)
        #expect(!committedLower)
        #expect(registry.cursor(for: "run:1") == 5)

        let owner2 = registry.claimOwner(topic: "run:1")
        #expect(owner2 != owner1)
        let committedStale = registry.commit(topic: "run:1", sequence: 9, ownerGeneration: owner1)
        #expect(!committedStale)
        #expect(registry.cursor(for: "run:1") == 5)

        let committed2 = registry.commit(topic: "run:1", sequence: 9, ownerGeneration: owner2)
        #expect(committed2)
        #expect(registry.cursor(for: "run:1") == 9)
    }

    @Test func deviceRunSubscriptionsRejectsMalformedAndStaleOwnerCommits() throws {
        var subscriptions = DeviceRunSubscriptions()
        let stream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let subID = UUID()
        let registration = subscriptions.addObserver(
            "run:atomic", id: subID, after: 3, manualCommit: true, continuation: stream.continuation
        )
        #expect(registration.afterSeq == 3)

        let invalidEvent: [String: Any] = ["kind": "realtime.event", "payload": ["topic": "run:atomic", "seq": 4]]
        let invalidResult = try subscriptions.receive(invalidEvent, data: JSONSerialization.data(withJSONObject: invalidEvent))
        #expect(invalidResult == nil)
        #expect(subscriptions.committedCursor(for: "run:atomic", id: subID) == 3)
        #expect(subscriptions.topicCursor(for: "run:atomic") == 3)

        let validEvent = deltaEvent(topic: "run:atomic", sequence: 4)
        let validResult = try subscriptions.receive(validEvent, data: JSONSerialization.data(withJSONObject: validEvent))
        #expect(validResult == nil)
        #expect(subscriptions.committedCursor(for: "run:atomic", id: subID) == 3)
        #expect(subscriptions.topicCursor(for: "run:atomic") == 3)

        let staleCommit = subscriptions.commitCursor("run:atomic", id: subID, ownerGeneration: registration.ownerGeneration - 1, sequence: 4)
        #expect(!staleCommit)
        #expect(subscriptions.topicCursor(for: "run:atomic") == 3)

        let validCommit = subscriptions.commitCursor("run:atomic", id: subID, ownerGeneration: registration.ownerGeneration, sequence: 4)
        #expect(validCommit)
        #expect(subscriptions.committedCursor(for: "run:atomic", id: subID) == 4)
        #expect(subscriptions.topicCursor(for: "run:atomic") == 4)
    }

    @Test func deviceRunSubscriptionsDoesNotAdvanceTerminatedStreamCursor() throws {
        var subscriptions = DeviceRunSubscriptions()
        let terminatedStream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        terminatedStream.continuation.finish()
        let deadID = UUID()
        _ = subscriptions.addObserver("run:dead", id: deadID, after: 1, manualCommit: false, continuation: terminatedStream.continuation)

        let event = deltaEvent(topic: "run:dead", sequence: 2)
        let result = try subscriptions.receive(event, data: JSONSerialization.data(withJSONObject: event))
        #expect(result == nil)
        #expect(subscriptions.committedCursor(for: "run:dead", id: deadID) == 1)
    }

    private func deltaEvent(topic: String, sequence: Int) -> [String: Any] {
        [
            "kind": "realtime.event",
            "payload": [
                "topic": topic,
                "seq": sequence,
                "event": "assistant_delta",
                "data": ["payload": ["messageId": "m1", "offset": 0, "delta": "hi"]]
            ]
        ]
    }
}
