import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct AssistantSteeredMessageTests {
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
}
