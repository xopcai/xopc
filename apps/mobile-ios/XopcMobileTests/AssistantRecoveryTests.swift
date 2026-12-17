import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct AssistantRecoveryTests {
    @Test func visibleHistorySkipsSilentFragmentsAcrossThePageBoundary() {
        let user = TimelineMessage(id: "user", role: "user", text: "hello", isPending: false)
        let hidden = TimelineMessage(id: "a", role: "assistant", text: " NO_RE", isPending: true,
                                     answerConfirmed: false, conversationSurface: true)
        let live = TimelineMessage(id: "b", role: "assistant", text: "你好", isPending: true,
                                   answerConfirmed: false, conversationSurface: true)
        let rows = VisibleTimeline([user, hidden, live, hidden])
        #expect(rows.count == 2)
        #expect(rows.message(at: 0).id == "user")
        #expect(rows.message(at: 1).id == "b")
        #expect(VisibleTimeline([hidden]).isEmpty)
    }

    @Test func handbackMatchesOnlyFinishedRepliesFromTheSameTurn() {
        let buffer = ChatStreamBuffer()
        _ = buffer.append(recoveryDelta("Continued", offset: 0), runID: "handoff", visible: [])
        let live = buffer.drain([])
        var row = TimelineMessage(id: "row-5", role: "assistant", text: "Continued", isPending: false, turnId: "handoff")
        buffer.confirmSavedReplies([row], visible: live)
        #expect(buffer.containsLive("answer"))
        let finished = buffer.finish(live)
        row.turnId = "earlier"
        buffer.confirmSavedReplies([row], visible: finished)
        #expect(buffer.containsLive("answer"))
        row.turnId = "handoff"
        row.text = "Different"
        buffer.confirmSavedReplies([row], visible: finished)
        #expect(buffer.containsLive("answer"))
        row.text = "Continued"
        buffer.confirmSavedReplies([row], visible: finished)
        #expect(!buffer.containsLive("answer"))
    }

    @Test func handbackIgnoresTrailingWhitespaceDifferencesBetweenStreamAndSavedHistory() {
        let buffer = ChatStreamBuffer()
        _ = buffer.append(recoveryDelta("Ready\n", offset: 0), runID: "turn-1", visible: [])
        let finished = buffer.finish(buffer.drain([]))
        let saved = TimelineMessage(id: "row-4", role: "assistant", text: "Ready", isPending: false, turnId: "turn-1")

        buffer.confirmSavedReplies([saved], visible: finished)
        #expect(!buffer.containsLive("answer"))
    }

    @Test func longReplayAcrossPendingSuffix() {
        let buffer = ChatStreamBuffer()
        let text = String(repeating: "甲😀", count: 100_000)
        var rows: [TimelineMessage] = []
        _ = buffer.append(recoveryDelta(text, offset: 0), runID: "run", visible: rows)
        buffer.drain(into: &rows)
        _ = buffer.append(recoveryDelta("乙", offset: text.utf16.count), runID: "run", visible: rows)
        #expect(buffer.append(recoveryDelta("😀错", offset: text.utf16.count - 2), runID: "run", visible: rows) == "gap")
        #expect(buffer.append(recoveryDelta("😀乙丙", offset: text.utf16.count - 2), runID: "run", visible: rows) == "accepted")
        buffer.drain(into: &rows)
        #expect(rows.last?.text == text + "乙丙")
    }

    @Test func longHistoryStreamingPreservesIdentityAndReplays() {
        let buffer = ChatStreamBuffer()
        var history = (0 ..< 10000).map { index in
            TimelineMessage(id: "row-\(index)", role: "user", text: "消息 \(index)", isPending: false)
        }
        let clock = ContinuousClock()
        var durations: [Duration] = []
        for frame in 0 ..< 120 {
            let elapsed = clock.measure {
                for token in 0 ..< 16 {
                    _ = buffer.append(recoveryDelta("a", offset: frame * 16 + token), runID: "run",
                                      visible: history, conversationSurface: true)
                }
                buffer.drain(into: &history)
            }
            durations.append(elapsed)
        }
        let rows = VisibleTimeline(history)
        #expect(rows.count == 10001)
        #expect(rows[0].id == "row-0")
        #expect(rows[10000].id == "answer")
        #expect(rows.message(at: 10000).text == String(repeating: "a", count: 1920))
        #expect(buffer.append(recoveryDelta("a", offset: 0), runID: "run", visible: history) == "replay")
        print("LongChatBench streamBatchP95=\(durations.sorted()[113])")
    }
}

extension AssistantRecoveryTests {
    @Test func aGenericA2uiCardSurvivesCompletionAndReopening() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.existing(id: "history", title: "A2UI", agentId: "main")
        let packet = """
        {"version":"1.0","createSurface":{"surfaceId":"card","catalogId":"https://a2ui.org/basic"}}
        """
        let realtime = """
        {"kind":"realtime.event","payload":{"seq":1,"event":"ui_surface","data":{"payload":{
          "kind":"a2ui_surface","surfaceId":"card","operation":"open","revision":1,"messagesV1":[\(packet)]
        }}}}
        """
        let event = try #require(JSONDecoder().decode(RealtimeServerFrame.self, from: Data(realtime.utf8)).runEvent)
        state.apply(event, runID: "run")
        #expect(state.messages.filter(\.isVisibleInTimeline).first?.a2uiSurfaces.first?.id == "card")
        state.apply(.init(name: "run_end", sequence: 2, messageId: nil, delta: nil, offset: nil,
                          status: "success", errorMessage: nil, toolName: nil, stage: nil), runID: "run")
        #expect(state.messages.first?.a2uiSurfaces.first?.revision == 1)

        let history = """
        {"id":"saved","role":"assistant","turnId":"run","content":"","deliveries":[
          {"operation":"created","presentation":{"kind":"a2ui_surface","surfaceId":"card",
          "fallbackMarkdown":"Card fallback","messagesV1":[\(packet)]}}]}
        """
        var gateway = GatewayStub()
        gateway.historyMessages = try [JSONDecoder().decode(WireMessage.self, from: Data(history.utf8))]
        let reopened = AssistantState()
        await reopened.loadConversation(conversation, using: gateway)
        let card = try #require(reopened.messages.first?.a2uiSurfaces.first)
        #expect(card.id == "card")
        #expect(card.fallbackMarkdown == "Card fallback")
        #expect(card.messagesV1 == event.a2uiSurfaces.first?.messagesV1)
    }

    @Test func aSuccessfulMusicToolInvalidatesJobsWithoutWaitingForTheRunToEnd() {
        let state = AssistantState()
        func applyTool(_ tool: String, status: String, sequence: Int) {
            state.apply(.init(name: "tool_end", sequence: sequence, messageId: nil, delta: nil, offset: nil,
                              status: status, errorMessage: nil, toolName: tool, stage: nil, presentation: nil), runID: "run")
        }
        applyTool("music_generation", status: "error", sequence: 1)
        applyTool("video_draft", status: "success", sequence: 2)
        #expect(state.musicJobsRevision == 0)
        applyTool("music_generation", status: "success", sequence: 3)
        #expect(state.musicJobsRevision == 1)
        #expect(state.runProgress.terminalStatus == nil)
    }

    @Test func aRemovedConversationIsReportedOnResume() async {
        let state = AssistantState()
        let conversation = ConversationSelection.existing(id: "history", title: "Conversation", agentId: "main")
        var gateway = GatewayStub()
        gateway.historyMessages = [WireMessage(id: "message", messageId: nil, turnId: nil, role: "user",
                                               content: .text("Hello"), deliveries: nil, rawContent: nil, toolCalls: nil, attachments: nil, media: nil, metadata: nil)]
        await state.loadConversation(conversation, using: gateway)
        #expect(state.messages.count == 1)
        gateway.historyMissing = true
        await state.loadConversation(conversation, using: gateway)
        #expect(state.unavailableConversationID == conversation.id)
        #expect(state.messages.isEmpty)
    }

    @Test func aSendAcceptedAfterSwitchingIsNotReportedAsFailed() async {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main")
        let receipt = PendingReceiptGate()
        var gateway = GatewayStub()
        gateway.sendDelay = { await receipt.wait() }
        await state.loadConversation(conversation, using: gateway)
        let sender = Task { await state.send("Hello", to: conversation, using: gateway) }
        while await receipt.sendCount == 0 {
            await Task.yield()
        }
        await state.loadConversation(.draft(agentId: "main"), using: gateway)
        await receipt.release()
        #expect(await sender.value == conversation.materialized(transcriptId: "transcript"))
        #expect(state.messages.isEmpty)
    }

    @Test func assistantResumesWhenReceiptArrivesAfterForeground() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        await state.loadConversation(conversation, using: GatewayStub())
        let stream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let receipt = PendingReceiptGate()
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"),
                                  sendInputState: InputState(activeRunId: "run"))
        gateway.runStream = stream.stream
        gateway.sendDelay = { await receipt.wait() }
        gateway.abortObserver = { await receipt.recordAbort() }
        let sender = Task { await state.send("Hello", to: conversation, using: gateway) }
        defer { state.pauseConversation(); sender.cancel(); stream.continuation.finish() }
        for _ in 0 ..< 100 {
            if await receipt.sendCount == 1 {
                break
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(state.isSending)
        #expect(state.runID == nil)
        state.pauseConversation()
        await state.resumeConversation(conversation, using: gateway)
        await receipt.release()
        stream.continuation.yield(recoveryDelta("Resumed", offset: 0))
        try await waitForReply("Resumed", in: state)
        #expect(state.runID == "run")
        #expect(await receipt.sendCount == 1)
        #expect(await receipt.abortCount == 0)
    }

    @Test func assistantResumesOutputWithoutErasingOrDuplicatingItsPrefix() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        let first = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"))
        gateway.runStream = first.stream
        await state.loadConversation(conversation, using: gateway)
        first.continuation.yield(recoveryDelta("Hello", offset: 0))
        try await waitForReply("Hello", in: state)
        state.pauseConversation()
        let second = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        gateway.runStream = second.stream
        await state.resumeConversation(conversation, using: gateway)
        #expect(state.messages.map(\.text) == ["Hello"])
        second.continuation.yield(recoveryDelta("Hello", offset: 0))
        second.continuation.yield(recoveryDelta(" world", offset: 5))
        try await waitForReply("Hello world", in: state)
        #expect(state.messages.count == 1)
        state.pauseConversation()
        first.continuation.finish(); second.continuation.finish()
    }

    @Test func assistantRecoversCompletionThatHappenedInBackground() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        let first = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"))
        gateway.runStream = first.stream
        await state.loadConversation(conversation, using: gateway)
        first.continuation.yield(recoveryDelta("Partial", offset: 0))
        try await waitForReply("Partial", in: state)
        state.pauseConversation()
        gateway.activeRun = ActiveRun(active: false, runId: nil)
        gateway.historyMessages = [WireMessage(id: "answer", messageId: nil, turnId: "run", role: "assistant",
                                               content: .text("Complete"), deliveries: nil, rawContent: nil, toolCalls: nil, attachments: nil, media: nil, metadata: nil)]
        await state.resumeConversation(conversation, using: gateway)
        #expect(state.runID == nil)
        #expect(state.messages.map(\.text) == ["Complete"])
        #expect(!state.messages[0].isPending)
        state.pauseConversation(); first.continuation.finish()
    }

    @Test func assistantKeepsStreamingWhenForegroundHistoryIsOffline() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        let first = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"))
        gateway.runStream = first.stream
        await state.loadConversation(conversation, using: gateway)
        first.continuation.yield(recoveryDelta("Hello", offset: 0))
        try await waitForReply("Hello", in: state)
        state.pauseConversation()
        let second = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        gateway.runStream = second.stream; gateway.historyFails = true
        await state.resumeConversation(conversation, using: gateway)
        #expect(state.historyConnectionError)
        #expect(state.errorMessage == nil)
        second.continuation.yield(recoveryDelta(" again", offset: 5))
        try await waitForReply("Hello again", in: state)
        state.pauseConversation(); first.continuation.finish(); second.continuation.finish()
    }

    @Test func connectionRecoveryRetriesHistoryWithoutReplacingTheActiveStream() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        let stream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"))
        gateway.runStream = stream.stream
        await state.loadConversation(conversation, using: gateway)
        stream.continuation.yield(recoveryDelta("Hello", offset: 0))
        try await waitForReply("Hello", in: state)
        gateway.historyFails = true
        await state.synchronizeAfterConnection(conversation, using: gateway)
        #expect(state.historyConnectionError)
        #expect(state.messages.map(\.text) == ["Hello"])

        gateway.historyFails = false
        await state.synchronizeAfterConnection(conversation, using: gateway)
        #expect(!state.historyConnectionError)
        stream.continuation.yield(recoveryDelta(" again", offset: 5))
        try await waitForReply("Hello again", in: state)
        state.pauseConversation(); stream.continuation.finish()
    }

    @Test func assistantReconnectsAfterTransportLossWithoutManualRefresh() async throws {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        let first = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let second = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let replay = RunReplayStreams([first.stream, second.stream])
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"))
        gateway.runStreamFactory = { replay.next() }
        await state.loadConversation(conversation, using: gateway)
        first.continuation.yield(recoveryDelta("Hello", offset: 0))
        try await waitForReply("Hello", in: state)
        first.continuation.finish(throwing: URLError(.networkConnectionLost))
        second.continuation.yield(recoveryDelta("Hello", offset: 0))
        second.continuation.yield(recoveryDelta(" restored", offset: 5))
        try await waitForReply("Hello restored", in: state)
        #expect(state.messages.count == 1)
        state.pauseConversation(); second.continuation.finish()
    }

    @Test func assistantIgnoresPreviousConversationEventsAfterSelectionChanges() async throws {
        let state = AssistantState()
        let first = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let conversation = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "transcript")
        var gateway = GatewayStub(activeRun: ActiveRun(active: true, runId: "run"))
        gateway.runStream = first.stream
        await state.loadConversation(conversation, using: gateway)
        first.continuation.yield(recoveryDelta("Hello", offset: 0))
        try await waitForReply("Hello", in: state)
        let other = ConversationSelection.draft(agentId: "main").materialized(transcriptId: "other")
        await state.loadConversation(other, using: GatewayStub())
        first.continuation.yield(recoveryDelta(" stale", offset: 5))
        try await Task.sleep(for: .milliseconds(20))
        #expect(state.messages.isEmpty)
        #expect(state.runID == nil)
        state.pauseConversation(); first.continuation.finish()
    }

    @Test func switchingBackRestoresWarmProjectedMessagesBeforeNetworkSettles() async {
        let state = AssistantState()
        let convA = ConversationSelection.existing(id: "conv-a", title: "A", agentId: "main")
        let convB = ConversationSelection.existing(id: "conv-b", title: "B", agentId: "main")

        var gatewayA = GatewayStub()
        gatewayA.historyCacheScope = "scope-1"
        gatewayA.historyMessages = [
            WireMessage(id: "m-a", messageId: nil, turnId: nil, role: "assistant",
                        content: .text("**Cached A**"), deliveries: nil, rawContent: nil,
                        toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ]
        var gatewayB = GatewayStub()
        gatewayB.historyCacheScope = "scope-1"
        gatewayB.historyMessages = [
            WireMessage(id: "m-b", messageId: nil, turnId: nil, role: "user",
                        content: .text("Message B"), deliveries: nil, rawContent: nil,
                        toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ]

        await state.loadConversation(convA, using: gatewayA)
        await state.loadConversation(convB, using: gatewayB)
        #expect(state.messages.map(\.text) == ["Message B"])

        let gate = PendingReceiptGate()
        let diskCacheProbe = AsyncCounter()
        gatewayA.onCachedHistory = {
            await diskCacheProbe.increment()
            return nil
        }
        gatewayA.historyDelay = { await gate.wait() }

        let switchBack = Task { await state.loadConversation(convA, using: gatewayA) }
        for _ in 0 ..< 100 {
            if await gate.sendCount > 0 {
                break
            }
            await Task.yield()
        }
        #expect(!state.isLoadingHistory)
        #expect(state.messages.map(\.text) == ["**Cached A**"])
        #expect(!state.messages[0].markdownParts.isEmpty)
        #expect(await diskCacheProbe.value == 0)

        await gate.release()
        await switchBack.value
    }

    @Test func warmSnapshotIsScopedByGatewayHistoryScope() async {
        let state = AssistantState()
        let convA = ConversationSelection.existing(id: "conv-a", title: "A", agentId: "main")
        let convB = ConversationSelection.existing(id: "conv-b", title: "B", agentId: "main")
        var gatewayA = GatewayStub()
        gatewayA.historyCacheScope = "scope-1"
        gatewayA.historyMessages = [
            WireMessage(id: "m-a", messageId: nil, turnId: nil, role: "assistant",
                        content: .text("Scoped A"), deliveries: nil, rawContent: nil,
                        toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ]
        var gatewayB = GatewayStub()
        gatewayB.historyCacheScope = "scope-1"

        await state.loadConversation(convA, using: gatewayA)
        await state.loadConversation(convB, using: gatewayB)

        let otherScopeGate = PendingReceiptGate()
        var otherScopeGateway = GatewayStub()
        otherScopeGateway.historyCacheScope = "scope-2"
        otherScopeGateway.historyDelay = { await otherScopeGate.wait() }
        let crossScopeSwitch = Task { await state.loadConversation(convA, using: otherScopeGateway) }
        for _ in 0 ..< 100 {
            if await otherScopeGate.sendCount > 0 {
                break
            }
            await Task.yield()
        }
        #expect(state.isLoadingHistory)
        #expect(state.messages.isEmpty)
        await otherScopeGate.release()
        await crossScopeSwitch.value
    }

    @Test func secondaryConversationHydrationRunsConcurrently() async {
        let state = AssistantState()
        let conversation = ConversationSelection.existing(id: "conv-parallel", title: "Parallel", agentId: "main")
        let barrier = ConcurrentArrivalBarrier(required: 4)
        var gateway = GatewayStub()
        gateway.historyMessages = [
            WireMessage(id: "m-1", messageId: nil, turnId: nil, role: "user",
                        content: .text("Hi"), deliveries: nil, rawContent: nil,
                        toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ]
        gateway.onFetchContext = { await barrier.arrive() }
        gateway.onFetchClarification = { await barrier.arrive() }
        gateway.onFetchSecretRequests = { await barrier.arrive() }
        gateway.onFetchChatScheduleState = { await barrier.arrive() }

        await state.loadConversation(conversation, using: gateway)
        #expect(await barrier.arrivedCount == 4)
    }

    @Test func decodesRealtimeSteeredUserMessageEventWithoutDroppingFrame() throws {
        let json = """
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "run:run-steer-1",
            "seq": 5,
            "event": "user_message",
            "data": {
              "type": "user_message",
              "payload": {
                "message": {
                  "role": "user",
                  "turnId": "run-steer-1",
                  "content": "改查明天的航班",
                  "metadata": { "steered": true, "clientMessageId": "cm-steer-42" },
                  "timestamp": 1730000000000
                }
              }
            }
          }
        }
        """
        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(json.utf8))
        let event = try #require(frame.runEvent)
        #expect(event.name == "user_message")
        #expect(event.errorMessage == nil)
        #expect(event.userMessage?.clientMessageId == "cm-steer-42")
        #expect(event.userMessage?.text == "改查明天的航班")
        #expect(event.userMessage?.steered == true)
    }

    @Test func steeredUserMessagePreservesPreSteerConversationReplyAndOrdersPostSteerBelow() {
        let state = AssistantState()
        state.apply(
            RunStreamEvent(
                name: "assistant_delta", sequence: 1, messageId: "a0", delta: "先看今天的。",
                offset: 0, status: nil, errorMessage: nil, toolName: nil, stage: nil,
                textSurface: "conversation"
            ),
            runID: "run-1"
        )
        state.apply(
            RunStreamEvent(
                name: "user_message", sequence: 2, messageId: nil, delta: nil,
                offset: nil, status: nil, errorMessage: nil, toolName: nil, stage: nil,
                userMessage: RunStreamUserMessage(clientMessageId: "cm-1", text: "改看明天", timestampMs: nil, steered: true)
            ),
            runID: "run-1"
        )
        state.apply(
            RunStreamEvent(
                name: "assistant_delta", sequence: 3, messageId: "a1", delta: "好的，明天的如下。",
                offset: 0, status: nil, errorMessage: nil, toolName: nil, stage: nil,
                textSurface: "conversation"
            ),
            runID: "run-1"
        )

        #expect(state.messages.map(\.role) == ["assistant", "user", "assistant"])
        #expect(state.messages.map(\.text) == ["先看今天的。", "改看明天", "好的，明天的如下。"])
        #expect(state.messages[0].isPending == false)
    }

    private func recoveryDelta(_ text: String, offset: Int) -> RunStreamEvent {
        RunStreamEvent(name: "assistant_delta", sequence: offset + 1, messageId: "answer", delta: text,
                       offset: offset, status: nil, errorMessage: nil, toolName: nil, stage: nil)
    }

    private func waitForReply(_ text: String, in state: AssistantState) async throws {
        for _ in 0 ..< 250 {
            if state.messages.last?.text == text {
                return
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(state.messages.last?.text == text)
    }
}

private final class RunReplayStreams: @unchecked Sendable {
    private let lock = NSLock()
    private var streams: [AsyncThrowingStream<RunStreamEvent, Error>]

    init(_ streams: [AsyncThrowingStream<RunStreamEvent, Error>]) {
        self.streams = streams
    }

    func next() -> AsyncThrowingStream<RunStreamEvent, Error> {
        lock.withLock { streams.isEmpty ? AsyncThrowingStream { $0.finish() } : streams.removeFirst() }
    }
}

private actor AsyncCounter {
    private(set) var value = 0
    func increment() {
        value += 1
    }
}

private actor ConcurrentArrivalBarrier {
    private let required: Int
    private(set) var arrivedCount = 0
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init(required: Int) {
        self.required = required
    }

    func arrive() async {
        arrivedCount += 1
        if arrivedCount >= required {
            let pending = waiters
            waiters.removeAll()
            for waiter in pending {
                waiter.resume()
            }
            return
        }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }
}
