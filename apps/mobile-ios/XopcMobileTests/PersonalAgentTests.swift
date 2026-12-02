import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct PersonalAgentTests {
    @Test func decodesEmptyAndReadyPersonalAgentResponses() throws {
        let decoder = JSONDecoder()
        let empty = try decoder.decode(
            GatewayEnvelope<PersonalAgentRecord>.self,
            from: Data(#"{"ok":true,"payload":null}"#.utf8)
        )
        #expect(empty.isSuccessful)
        #expect(empty.payload == nil)

        let ready = try decoder.decode(
            GatewayEnvelope<PersonalAgentRecord>.self,
            from: Data(#"{"ok":true,"payload":{"agentId":"personal","conversationId":"fixed","state":"ready","displayName":"Ada","appearance":"loopi","errorMessage":null}}"#.utf8)
        )
        #expect(ready.payload?.isReady == true)
        #expect(ready.payload?.conversationId == "fixed")

        let configured = try decoder.decode(
            GatewayEnvelope<PersonalAgentRecord>.self,
            from: Data(#"""
            {"ok":true,"payload":{"agentId":"personal","conversationId":"fixed","state":"ready",
            "displayName":"Ada","appearance":"loopi-care","revision":4,
            "voiceCallPreferences":{"openingGreetingEnabled":false,"enginePreference":"natural"},
            "voicePreference":{"provider":"alibaba","model":"tts","voice":"voice-a"},
            "errorMessage":null}}
            """#.utf8)
        )
        #expect(configured.payload?.voiceCallPreferences?.openingGreetingEnabled == false)
        #expect(configured.payload?.voiceCallPreferences?.enginePreference == .natural)
        #expect(ready.payload?.voiceCallPreferences == nil)
        #expect(configured.payload?.revision == 4)
        #expect(configured.payload?.voicePreference?.voice == "voice-a")

        let failure = try decoder.decode(
            GatewayEnvelope<PersonalAgentRecord>.self,
            from: Data(#"{"ok":false,"error":"No compatible model"}"#.utf8)
        )
        #expect(failure.error?.message == "No compatible model")
    }

    @Test func decodesSelectableVoicesAndLocalizedNames() throws {
        let options = try JSONDecoder().decode([PersonalVoiceOption].self, from: Data(#"""
        [{"id":"default","name":"Default voice"},
         {"id":"voice-warm","name":"Warm voice","displayNames":{"zh-CN":"温暖","en":"Warm voice"}}]
        """#.utf8))
        #expect(options.count == 2)
        #expect(options[0].displayNames == nil)
        #expect(options[1].displayNames?["zh-CN"] == "温暖")
        #expect(options[1].id == "voice-warm")
    }

    @Test func proactiveSettingsRetainVersionAndDailyLimitsWhenEditingQuietHours() throws {
        let decoded = try JSONDecoder().decode(
            PersonalProactivitySettings.self,
            from: Data(#"{"revision":9,"mode":"balanced","timezone":"Asia/Shanghai","quietStart":22,"quietEnd":8,"dailyMessages":4,"dailyModelCalls":20}"#.utf8)
        )
        var edited = decoded
        edited.quietStart = 0
        edited.timezone = "UTC"
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(edited)) as? [String: Any]
        #expect(body?["revision"] as? Int == 9)
        #expect(body?["dailyMessages"] as? Int == 4)
        #expect(body?["dailyModelCalls"] as? Int == 20)
        #expect(body?["quietStart"] as? Int == 0)
        #expect(body?["timezone"] as? String == "UTC")
    }

    @Test func decodesUnreadSummary() throws {
        let summaryData = Data(#"""
        {
          "ok": true,
          "payload": {
            "ada": { "conversationId": "ada-1", "transcriptId": "tr-ada", "lastSeq": 10, "unreadCount": 2, "hasActiveRun": false },
            "conversations": {
              "totalUnreadCount": 3,
              "unreadConversationCount": 2,
              "activeRunCount": 1,
              "byConversation": [
                { "conversationId": "c-1", "transcriptId": "tr-1", "lastSeq": 8, "unreadCount": 2, "hasActiveRun": false },
                { "conversationId": "c-2", "transcriptId": "tr-2", "lastSeq": 4, "unreadCount": 1, "hasActiveRun": true }
              ]
            }
          }
        }
        """#.utf8)
        let envelope = try JSONDecoder().decode(GatewayEnvelope<ConversationUnreadSummary>.self, from: summaryData)
        #expect(envelope.isSuccessful)
        #expect(envelope.payload?.ada?.unreadCount == 2)
        #expect(envelope.payload?.conversations.totalUnreadCount == 3)
        #expect(envelope.payload?.conversations.activeRunCount == 1)
    }

    @Test func appliesRealtimeUnreadEvents() throws {
        let frameData = Data(#"""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "sessions",
            "seq": 5,
            "event": "session.unread.updated",
            "data": {
              "conversationId": "c-9",
              "domain": "conversations",
              "transcriptId": "tr-9",
              "lastSeq": 14,
              "unreadCount": 1,
              "totalDomainUnread": 4,
              "unreadConversationCount": 3,
              "preview": { "title": "Launch", "text": "Build succeeded" },
              "reason": "assistant_reply"
            }
          }
        }
        """#.utf8)
        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: frameData)
        let event = try #require(frame.runEvent)
        #expect(event.sessionUnread?.domain == "conversations")
        #expect(event.sessionUnread?.totalDomainUnread == 4)

        let state = ConversationUnreadState()
        let config = GatewayConfiguration.local
        state.applyRealtimeEvent(
            event,
            using: config,
            adaConversationID: "ada-1"
        )
        #expect(state.conversationsTotal(using: config) == 4)
        #expect(state.itemsByConversation(using: config)["c-9"]?.unreadCount == 1)
    }

    @Test func clearsRowUnreadImmediatelyAfterBulkMarkAllReadEvent() throws {
        let state = ConversationUnreadState()
        let config = GatewayConfiguration.local
        #expect(state.hasSummary(using: config) == false)
        #expect(ConversationRowPresentation.resolvedUnreadCount(live: nil, fallback: 5, hasUnreadSummary: false) == 5)
        #expect(ConversationRowPresentation.resolvedHasActiveRun(live: nil, fallback: true, hasUnreadSummary: false) == true)

        let incomingData = Data(#"""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "sessions",
            "seq": 6,
            "event": "session.unread.updated",
            "data": {
              "conversationId": "c-10",
              "domain": "conversations",
              "transcriptId": "tr-10",
              "lastSeq": 7,
              "unreadCount": 3,
              "totalDomainUnread": 3,
              "unreadConversationCount": 1,
              "reason": "assistant_reply"
            }
          }
        }
        """#.utf8)
        let incomingEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: incomingData).runEvent)
        state.applyRealtimeEvent(incomingEvent, using: config, adaConversationID: nil)
        #expect(state.conversationsTotal(using: config) == 3)

        let bulkReadData = Data(#"""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "sessions",
            "seq": 7,
            "event": "session.unread.updated",
            "data": {
              "conversationId": "",
              "domain": "conversations",
              "transcriptId": "",
              "lastSeq": 0,
              "unreadCount": 0,
              "totalDomainUnread": 0,
              "unreadConversationCount": 0,
              "reason": "marked_read"
            }
          }
        }
        """#.utf8)
        let bulkReadEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: bulkReadData).runEvent)
        state.applyRealtimeEvent(bulkReadEvent, using: config, adaConversationID: nil)

        #expect(state.conversationsTotal(using: config) == 0)
        #expect(state.hasSummary(using: config) == true)
        #expect(state.itemsByConversation(using: config)["c-10"] == nil)
        #expect(ConversationRowPresentation.resolvedUnreadCount(
            live: state.itemsByConversation(using: config)["c-10"],
            fallback: 3,
            hasUnreadSummary: state.hasSummary(using: config)
        ) == 0)
        #expect(ConversationRowPresentation.resolvedHasActiveRun(
            live: state.itemsByConversation(using: config)["c-10"],
            fallback: true,
            hasUnreadSummary: state.hasSummary(using: config)
        ) == false)

        // Single-conversation cross-device marked_read clears the row immediately without bumping listRevision.
        let revisionBeforeRead = state.listRevision
        let singleReadData = Data(#"""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "sessions",
            "seq": 8,
            "event": "session.unread.updated",
            "data": {
              "conversationId": "c-10",
              "domain": "conversations",
              "transcriptId": "tr-10",
              "lastSeq": 7,
              "unreadCount": 0,
              "totalDomainUnread": 0,
              "unreadConversationCount": 0,
              "reason": "marked_read"
            }
          }
        }
        """#.utf8)
        let singleReadEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: singleReadData).runEvent)
        state.applyRealtimeEvent(singleReadEvent, using: config, adaConversationID: nil)
        #expect(state.listRevision == revisionBeforeRead)
    }

    @Test func filtersWorkingTasksAndAdvancesCarouselSlides() throws {
        let items = try JSONDecoder().decode([PersonalOverviewWork].self, from: Data(#"""
        [
          {"id":"t-run","title":"Compare Android foldables","phase":"active","operationalState":"running","updatedAt":1,"presentation":{"status":"running"}},
          {"id":"t-queue","title":"Draft summary","phase":"active","operationalState":"queued","updatedAt":2,"presentation":{"status":"queued"}},
          {"id":"t-attn","title":"Approve plan","phase":"active","operationalState":"running","updatedAt":3,"attention":{"kind":"approval"},"presentation":{"status":"needsUser"}},
          {"id":"t-done","title":"Done task","phase":"closed","operationalState":"completed","updatedAt":4,"presentation":{"status":"completed"}}
        ]
        """#.utf8))

        let working = PersonalChatActivityPresentation.workingItems(from: items)
        #expect(working.map(\.id) == ["t-run", "t-queue"])
        #expect(PersonalChatActivityPresentation.attentionCount(from: items, pendingAttention: 0) == 1)
        #expect(PersonalChatActivityPresentation.attentionCount(from: items, pendingAttention: 3) == 3)
        #expect(PersonalChatActivityPresentation.resolvedSlideID(currentID: "", items: working) == "t-run")
        #expect(PersonalChatActivityPresentation.resolvedSlideID(currentID: "t-queue", items: working) == "t-queue")
        #expect(PersonalChatActivityPresentation.nextSlideID(after: "t-run", items: working) == "t-queue")
        #expect(PersonalChatActivityPresentation.nextSlideID(after: "t-queue", items: working) == "t-run")
    }
}
