import CoreGraphics
import Foundation
import Testing
@testable import XopcMobile

struct SwipeToReplyTests {
    @Test func directionLockAndStartSlop() {
        #expect(SwipeToReplyGeometry.shouldBegin(translation: CGPoint(x: -16, y: 0)))
        #expect(SwipeToReplyGeometry.shouldBegin(translation: CGPoint(x: -16, y: 10)))
        #expect(!SwipeToReplyGeometry.shouldBegin(translation: CGPoint(x: -16, y: 13)))
        #expect(!SwipeToReplyGeometry.shouldBegin(translation: CGPoint(x: 16, y: 0)))
        #expect(!SwipeToReplyGeometry.shouldBegin(translation: CGPoint(x: 0, y: -20)))

        #expect(!SwipeToReplyGeometry.exceedsStartSlop(translationX: -9.9))
        #expect(SwipeToReplyGeometry.exceedsStartSlop(translationX: -10))
        #expect(!SwipeToReplyGeometry.shouldActivate(translation: CGPoint(x: -8, y: 0)))
        #expect(SwipeToReplyGeometry.shouldActivate(translation: CGPoint(x: -12, y: 4)))
    }

    @Test func visualOffsetPreThresholdPostThresholdAndCap() {
        #expect(SwipeToReplyGeometry.visualOffset(forTranslationX: 12) == 0)
        #expect(SwipeToReplyGeometry.visualOffset(forTranslationX: 0) == 0)

        let midOffset = SwipeToReplyGeometry.visualOffset(forTranslationX: -20)
        #expect(abs(midOffset - -17.0) < 0.0001)

        let atThreshold = SwipeToReplyGeometry.visualOffset(forTranslationX: -56)
        #expect(abs(atThreshold - -47.6) < 0.0001)

        let postThreshold = SwipeToReplyGeometry.visualOffset(forTranslationX: -100)
        let expectedPost = -(47.6 + (100.0 - 56.0) * 0.22)
        #expect(abs(postThreshold - expectedPost) < 0.0001)

        let capped = SwipeToReplyGeometry.visualOffset(forTranslationX: -400)
        #expect(abs(capped - -74.0) < 0.0001)
    }

    @Test func reduceMotionScalesTravelWhilePreservingProgress() {
        let reduced = SwipeToReplyGeometry.step(translationX: -56, currentlyArmed: false, reduceMotion: true)
        #expect(abs(reduced.visualOffset - (-47.6 * 0.35)) < 0.0001)
        #expect(abs(reduced.progress - 1.0) < 0.0001)
        #expect(reduced.isArmed)
        #expect(reduced.didCrossIntoArmed)
    }

    @Test func hysteresisThresholdAndRearm() {
        let before = SwipeToReplyGeometry.step(translationX: -55.9, currentlyArmed: false)
        #expect(!before.isArmed)
        #expect(!before.didCrossIntoArmed)

        let crossed = SwipeToReplyGeometry.step(translationX: -56, currentlyArmed: false)
        #expect(crossed.isArmed)
        #expect(crossed.didCrossIntoArmed)
        #expect(abs(crossed.progress - 1.0) < 0.0001)

        let deeper = SwipeToReplyGeometry.step(translationX: -72, currentlyArmed: crossed.isArmed)
        #expect(deeper.isArmed)
        #expect(!deeper.didCrossIntoArmed)

        let insideHysteresis = SwipeToReplyGeometry.step(translationX: -44, currentlyArmed: deeper.isArmed)
        #expect(insideHysteresis.isArmed)
        #expect(!insideHysteresis.didCrossIntoArmed)

        let disarmed = SwipeToReplyGeometry.step(translationX: -43.5, currentlyArmed: insideHysteresis.isArmed)
        #expect(!disarmed.isArmed)
        #expect(!disarmed.didCrossIntoArmed)

        let rearmed = SwipeToReplyGeometry.step(translationX: -56, currentlyArmed: disarmed.isArmed)
        #expect(rearmed.isArmed)
        #expect(rearmed.didCrossIntoArmed)
    }

    @Test func badgeScaleAndOpacityFollowProgress() {
        #expect(abs(SwipeToReplyGeometry.badgeScale(progress: 0) - 0.55) < 0.0001)
        #expect(abs(SwipeToReplyGeometry.badgeScale(progress: 1) - 1.0) < 0.0001)
        #expect(abs(SwipeToReplyGeometry.badgeScale(progress: 1, popScale: 1.18) - 1.18) < 0.0001)
        #expect(SwipeToReplyGeometry.badgeOpacity(progress: 0) == 0)
        #expect(SwipeToReplyGeometry.badgeOpacity(progress: 1) == 1)
    }

    @Test func messageReplyToCodableRoundTrip() throws {
        let original = MessageReplyTo(
            messageId: "entry-123",
            role: "assistant",
            authorName: "Ada",
            preview: "Here is the rollout plan",
            mediaSummary: "[Image]",
            unavailable: false
        )
        let data = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(MessageReplyTo.self, from: data)
        #expect(decoded == original)

        let minimalJSON = Data("""
        {
          "messageId": "entry-456",
          "role": "user",
          "preview": "Check this"
        }
        """.utf8)
        let minimal = try JSONDecoder().decode(MessageReplyTo.self, from: minimalJSON)
        #expect(minimal.messageId == "entry-456")
        #expect(minimal.role == "user")
        #expect(minimal.authorName == nil)
        #expect(minimal.preview == "Check this")
        #expect(minimal.mediaSummary == nil)
        #expect(minimal.unavailable == nil)
    }

    @Test func wireHistoryProjectsTranscriptEntryIdAndReplyTo() throws {
        let json = Data("""
        {
          "id": "m-1",
          "transcriptEntryId": "entry-user-1",
          "role": "user",
          "content": "Sounds good",
          "metadata": {
            "clientMessageId": "cm-1",
            "replyTo": {
              "messageId": "entry-assistant-0",
              "role": "assistant",
              "authorName": "Ada",
              "preview": "Ready to ship?"
            }
          }
        }
        """.utf8)
        let wire = try JSONDecoder().decode(WireMessage.self, from: json)
        let timeline = AssistantState.timeline(from: [wire])
        let message = try #require(timeline.first)

        #expect(message.transcriptEntryId == "entry-user-1")
        #expect(message.clientMessageID == "cm-1")
        #expect(message.replyTo?.messageId == "entry-assistant-0")
        #expect(message.replyTo?.authorName == "Ada")
        #expect(message.replyTo?.preview == "Ready to ship?")
        #expect(message.canQuote)
    }

    @Test func realtimeUserMessageDecodesReplyTo() throws {
        let frameJSON = Data("""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "run:r-1",
            "seq": 3,
            "event": "user_message",
            "data": {
              "type": "user_message",
              "payload": {
                "message": {
                  "role": "user",
                  "content": "Follow up",
                  "metadata": {
                    "clientMessageId": "cm-9",
                    "steered": true,
                    "replyTo": {
                      "messageId": "entry-7",
                      "role": "assistant",
                      "preview": "Initial answer"
                    }
                  }
                }
              }
            }
          }
        }
        """.utf8)

        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: frameJSON)
        let event = try #require(frame.runEvent)
        let userMessage = try #require(event.userMessage)

        #expect(userMessage.clientMessageId == "cm-9")
        #expect(userMessage.replyTo?.messageId == "entry-7")
        #expect(userMessage.replyTo?.preview == "Initial answer")
    }

    @Test func timelineMessageCanQuoteRules() {
        let finalizedAssistant = TimelineMessage(
            id: "a1", role: "assistant", text: "Answer", isPending: false, transcriptEntryId: "entry-a1"
        )
        #expect(finalizedAssistant.canQuote)

        let pendingAssistant = TimelineMessage(
            id: "a2", role: "assistant", text: "Streaming", isPending: true, transcriptEntryId: "entry-a2"
        )
        #expect(!pendingAssistant.canQuote)

        let unconfirmedAssistant = TimelineMessage(
            id: "a3", role: "assistant", text: "Draft", isPending: false, answerConfirmed: false, transcriptEntryId: "entry-a3"
        )
        #expect(!unconfirmedAssistant.canQuote)

        let finalizedUserByClientID = TimelineMessage(
            id: "cm-1", role: "user", text: "Just sent", isPending: false, clientMessageID: "cm-1"
        )
        #expect(finalizedUserByClientID.canQuote)

        let failedUser = TimelineMessage(
            id: "cm-2", role: "user", text: "Failed", isPending: false, clientMessageID: "cm-2", isFailed: true
        )
        #expect(!failedUser.canQuote)

        let unidentifiable = TimelineMessage(id: "u-no-id", role: "user", text: "No IDs", isPending: false)
        #expect(!unidentifiable.canQuote)
    }

    @Test func messageInputCommandEncodesAndOmitsReplyTo() throws {
        let withBoth = MessageInputCommand(
            content: "Reply text",
            attachments: nil,
            contextRefs: nil,
            replyTo: MessageReplyToCommand(messageId: "entry-1", clientMessageId: "cm-1")
        )
        let encodedWithBoth = try JSONEncoder().encode(withBoth)
        let dictWithBoth = try #require(JSONSerialization.jsonObject(with: encodedWithBoth) as? [String: Any])
        let replyDict = try #require(dictWithBoth["replyTo"] as? [String: Any])
        #expect(replyDict["messageId"] as? String == "entry-1")
        #expect(replyDict["clientMessageId"] as? String == "cm-1")

        let withClientOnly = MessageInputCommand(
            content: "Reply to just-sent",
            attachments: nil,
            contextRefs: nil,
            replyTo: MessageReplyToCommand(messageId: nil, clientMessageId: "cm-only")
        )
        let encodedClientOnly = try JSONEncoder().encode(withClientOnly)
        let dictClientOnly = try #require(JSONSerialization.jsonObject(with: encodedClientOnly) as? [String: Any])
        let clientOnlyReply = try #require(dictClientOnly["replyTo"] as? [String: Any])
        #expect(clientOnlyReply["messageId"] == nil)
        #expect(clientOnlyReply["clientMessageId"] as? String == "cm-only")

        let withoutReply = MessageInputCommand(
            content: "Plain message",
            attachments: nil,
            contextRefs: nil,
            replyTo: nil
        )
        let encodedWithout = try JSONEncoder().encode(withoutReply)
        let dictWithout = try #require(JSONSerialization.jsonObject(with: encodedWithout) as? [String: Any])
        #expect(dictWithout["replyTo"] == nil)
    }

    @Test func composerReplyDraftBuildsExpectedCommandAndPersistsInSavedDraft() throws {
        let userMessage = TimelineMessage(
            id: "u1",
            role: "user",
            text: "Line 1\n\nLine 2",
            isPending: false,
            transcriptEntryId: "entry-u1",
            clientMessageID: "cm-u1"
        )
        let userDraft = ComposerReplyDraft.from(message: userMessage, authorName: "You", locale: Locale(identifier: "en"))
        #expect(userDraft.command == MessageReplyToCommand(messageId: "entry-u1", clientMessageId: "cm-u1"))
        #expect(userDraft.preview == "Line 1 Line 2")

        let assistantMessage = TimelineMessage(
            id: "a1",
            role: "assistant",
            text: "Assistant reply",
            isPending: false,
            transcriptEntryId: "entry-a1"
        )
        let assistantDraft = ComposerReplyDraft.from(message: assistantMessage, authorName: "Ada", locale: Locale(identifier: "en"))
        #expect(assistantDraft.command == MessageReplyToCommand(messageId: "entry-a1", clientMessageId: nil))

        let saved = SavedComposerDraft(text: "Draft", replyTo: userDraft)
        let roundTripped = try JSONDecoder().decode(SavedComposerDraft.self, from: JSONEncoder().encode(saved))
        #expect(roundTripped == saved)

        let legacyJSON = Data(#"{"text":"Old","attachments":[],"references":[],"intakeReceipts":[]}"#.utf8)
        let legacyDecoded = try JSONDecoder().decode(SavedComposerDraft.self, from: legacyJSON)
        #expect(legacyDecoded.text == "Old")
        #expect(legacyDecoded.replyTo == nil)
    }
}

struct SwipeToReplyRealtimeAndLayoutTests {
    @Test func badgeVerticalOffsetCentersShortRowsAndTracksTouchOnTallRows() {
        #expect(SwipeToReplyGeometry.badgeVerticalOffset(rowHeight: 80, touchY: 16) == 0)
        #expect(SwipeToReplyGeometry.badgeVerticalOffset(rowHeight: 600, touchY: nil) == 0)
        #expect(abs(SwipeToReplyGeometry.badgeVerticalOffset(rowHeight: 600, touchY: 500) - 200) < 0.0001)
        #expect(abs(SwipeToReplyGeometry.badgeVerticalOffset(rowHeight: 600, touchY: 4) - -272) < 0.0001)
        #expect(abs(SwipeToReplyGeometry.badgeVerticalOffset(rowHeight: 600, touchY: 598) - 272) < 0.0001)
    }

    @Test func realtimeAssistantMessageEndDecodesTranscriptEntryId() throws {
        let frameJSON = Data("""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "run:r-2",
            "seq": 8,
            "event": "assistant_message_end",
            "data": {
              "type": "assistant_message_end",
              "payload": {
                "messageId": "msg-a2",
                "presentation": "answer",
                "transcriptEntryId": "entry-live-a2"
              }
            }
          }
        }
        """.utf8)
        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: frameJSON)
        let event = try #require(frame.runEvent)
        #expect(event.name == "assistant_message_end")
        #expect(event.messageId == "msg-a2")
        #expect(event.presentation == "answer")
        #expect(event.transcriptEntryId == "entry-live-a2")
    }
}
