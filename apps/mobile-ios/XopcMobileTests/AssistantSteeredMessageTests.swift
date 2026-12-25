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

    private static var attachmentOnlySteerJSON: String {
        """
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "run:run-steer-img",
            "seq": 6,
            "event": "user_message",
            "data": {
              "type": "user_message",
              "payload": {
                "message": {
                  "role": "user",
                  "turnId": "run-steer-img",
                  "content": "",
                  "attachments": [
                    {
                      "id": "att-1",
                      "type": "image",
                      "name": "design.png",
                      "mimeType": "image/png",
                      "size": 2048,
                      "uri": "xopc-media:att-1.png"
                    },
                    {
                      "id": "att-2",
                      "type": "file",
                      "name": "spec.pdf",
                      "mimeType": "application/pdf",
                      "size": 4096,
                      "uri": "xopc-media:att-2.pdf"
                    }
                  ],
                  "metadata": { "steered": true, "clientMessageId": "cm-steer-img-1" },
                  "timestamp": 1730000001000
                }
              }
            }
          }
        }
        """
    }

    @Test func decodesAndInsertsAttachmentOnlySteeredUserMessage() throws {
        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(Self.attachmentOnlySteerJSON.utf8))
        let event = try #require(frame.runEvent)
        let userMessage = try #require(event.userMessage)
        #expect(userMessage.text.isEmpty)
        #expect(userMessage.attachments.count == 2)
        #expect(userMessage.attachments.map(\.uri) == ["xopc-media:att-1.png", "xopc-media:att-2.pdf"])

        let state = AssistantState()
        state.apply(event, runID: "run-steer-img")
        #expect(state.messages.count == 1)
        #expect(state.messages[0].id == "cm-steer-img-1")
        #expect(state.messages[0].text.isEmpty)
        #expect(state.messages[0].attachments.count == 2)
        #expect(state.messages[0].attachments[0].name == "design.png")
    }

    private static var optimisticSteerImage: HistoryAttachment {
        HistoryAttachment(
            mediaID: "att-img",
            type: "image",
            name: "photo.png",
            mimeType: "image/png",
            size: 1024,
            uri: "xopc-media:att-img.png",
            duration: nil,
            workspaceRelativePath: nil,
            extractedText: nil
        )
    }

    @Test func backfillsAttachmentsOntoMatchingOptimisticSteeredUserMessage() {
        let state = AssistantState()
        state.apply(
            RunStreamEvent(
                name: "user_message",
                sequence: 3,
                messageId: nil,
                delta: nil,
                offset: nil,
                status: nil,
                errorMessage: nil,
                toolName: nil,
                stage: nil,
                userMessage: RunStreamUserMessage(
                    clientMessageId: "cm-local-1",
                    text: "已发送 1 个附件",
                    timestampMs: 1_730_000_000_000,
                    steered: true
                )
            ),
            runID: "run-local-1"
        )
        #expect(state.messages.count == 1)
        #expect(state.messages[0].attachments.isEmpty)

        let image = Self.optimisticSteerImage
        state.apply(
            RunStreamEvent(
                name: "user_message",
                sequence: 4,
                messageId: nil,
                delta: nil,
                offset: nil,
                status: nil,
                errorMessage: nil,
                toolName: nil,
                stage: nil,
                userMessage: RunStreamUserMessage(
                    clientMessageId: "cm-local-1",
                    text: "",
                    timestampMs: 1_730_000_000_500,
                    steered: true,
                    attachments: [image]
                )
            ),
            runID: "run-local-1"
        )

        #expect(state.messages.count == 1)
        #expect(state.messages[0].isPending == false)
        #expect(state.messages[0].turnId == "run-local-1")
        #expect(state.messages[0].text.isEmpty)
        #expect(state.messages[0].attachments == [image])
    }
}
