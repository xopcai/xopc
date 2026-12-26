import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

@MainActor
struct AssistantTests {
    @Test func decodesEmptyAndReadyAssistantResponses() throws {
        let decoder = JSONDecoder()
        let empty = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"{"ok":true,"payload":null}"#.utf8)
        )
        #expect(empty.isSuccessful)
        #expect(empty.payload == nil)

        let ready = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"{"ok":true,"payload":{"agentId":"assistant-000000000001","conversationId":"fixed","state":"ready","displayName":"Ada","appearance":"loopi","errorMessage":null}}"#.utf8)
        )
        #expect(ready.payload?.isReady == true)
        #expect(ready.payload?.conversationId == "fixed")

        let configured = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"""
            {"ok":true,"payload":{"agentId":"assistant-000000000001","conversationId":"fixed","state":"ready",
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
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"{"ok":false,"error":"No compatible model"}"#.utf8)
        )
        #expect(failure.error?.message == "No compatible model")
    }

    @Test func decodesVoiceCallPreferencesWithoutLegacyOpeningGreetingKey() throws {
        let decoder = JSONDecoder()
        func decodePayload(preferencesJSON: String) throws -> GatewayEnvelope<AssistantRecord> {
            let json = """
            {"ok":true,"payload":{"agentId":"assistant-000000000001","conversationId":"fixed","state":"ready",\
            "displayName":"Ada","appearance":"loopi","voiceCallPreferences":\(preferencesJSON)}}
            """
            return try decoder.decode(GatewayEnvelope<AssistantRecord>.self, from: Data(json.utf8))
        }

        let emptyPreferences = try decodePayload(preferencesJSON: "{}")
        #expect(emptyPreferences.isSuccessful)
        #expect(emptyPreferences.payload?.isReady == true)
        #expect(emptyPreferences.payload?.voiceCallPreferences?.openingGreetingEnabled == true)
        #expect(emptyPreferences.payload?.voiceCallPreferences?.enginePreference == nil)

        let modernPreferences = try decodePayload(
            preferencesJSON: #"{"naturalModel":"boson/higgs-realtime","higgsVoice":"chloe"}"#
        )
        #expect(modernPreferences.isSuccessful)
        #expect(modernPreferences.payload?.voiceCallPreferences?.openingGreetingEnabled == true)
        #expect(modernPreferences.payload?.voiceCallPreferences?.enginePreference == nil)

        let explicitFalse = try decodePayload(
            preferencesJSON: #"{"openingGreetingEnabled":false,"enginePreference":"unknown-future-mode"}"#
        )
        #expect(explicitFalse.isSuccessful)
        #expect(explicitFalse.payload?.voiceCallPreferences?.openingGreetingEnabled == false)
        #expect(explicitFalse.payload?.voiceCallPreferences?.enginePreference == nil)
    }

    @Test func decodesSelectableVoicesAndLocalizedNames() throws {
        let options = try JSONDecoder().decode([AssistantVoiceOption].self, from: Data(#"""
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
            ProactivitySettings.self,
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
            "assistant": { "conversationId": "ada-1", "transcriptId": "tr-ada", "lastSeq": 10, "unreadCount": 2, "hasActiveRun": false },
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
        #expect(envelope.payload?.assistant?.unreadCount == 2)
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
            assistantConversationID: "ada-1"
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

        let incomingEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: Self.incomingData).runEvent)
        state.applyRealtimeEvent(incomingEvent, using: config, assistantConversationID: nil)
        #expect(state.conversationsTotal(using: config) == 3)

        let bulkReadEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: Self.bulkReadData).runEvent)
        state.applyRealtimeEvent(bulkReadEvent, using: config, assistantConversationID: nil)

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
        let singleReadEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: Self.singleReadData).runEvent)
        state.applyRealtimeEvent(singleReadEvent, using: config, assistantConversationID: nil)
        #expect(state.listRevision == revisionBeforeRead)
    }

    @Test func filtersWorkingTasksAndAdvancesCarouselSlides() throws {
        let items = try JSONDecoder().decode([AssistantOverviewWork].self, from: Data(#"""
        [
          {"id":"t-run","title":"Compare Android foldables","phase":"active","operationalState":"running","updatedAt":1,"presentation":{"status":"running"}},
          {"id":"t-queue","title":"Draft summary","phase":"active","operationalState":"queued","updatedAt":2,"presentation":{"status":"queued"}},
          {"id":"t-attn","title":"Approve plan","phase":"active","operationalState":"running","updatedAt":3,"attention":{"kind":"approval"},"presentation":{"status":"needsUser"}},
          {"id":"t-done","title":"Done task","phase":"closed","operationalState":"completed","updatedAt":4,"presentation":{"status":"completed"}}
        ]
        """#.utf8))

        let working = AssistantChatActivityPresentation.workingItems(from: items)
        #expect(working.map(\.id) == ["t-run", "t-queue"])
        #expect(AssistantChatActivityPresentation.attentionCount(from: items) == 1)
        #expect(AssistantChatActivityPresentation.resolvedSlideID(currentID: "", items: working) == "t-run")
        #expect(AssistantChatActivityPresentation.resolvedSlideID(currentID: "t-queue", items: working) == "t-queue")
        #expect(AssistantChatActivityPresentation.nextSlideID(after: "t-run", items: working) == "t-queue")
        #expect(AssistantChatActivityPresentation.nextSlideID(after: "t-queue", items: working) == "t-run")
    }
}

extension AssistantTests {
    @Test func assistantNamePillAdaptsToShortNamesAndCapsAtMaxWidth() throws {
        let config = try GatewayConfiguration(baseURL: #require(URL(string: "http://127.0.0.1:18791")), token: "")
        func measuredWidth(for name: String) -> CGFloat {
            let view = AssistantChatActivityBar(
                configuration: config, conversationID: "", displayName: name,
                isActive: false, refreshToken: 0, onOpenAttention: {}, onOpenTask: { _ in }
            )
            let host = UIHostingController(rootView: view)
            return host.sizeThatFits(in: CGSize(width: 393, height: 120)).width
        }

        let shortWidth = measuredWidth(for: "Ada")
        let longWidth = measuredWidth(for: "A Very Long Assistant Display Name That Exceeds Maximum Pill Width")
        #expect(shortWidth > 30 && shortWidth < 120)
        #expect(longWidth <= AssistantChatActivityPresentation.namePillMaxWidth + 0.5)
        #expect(longWidth > shortWidth)
    }

    @Test func composerReplyPreviewBarStaysCompactVertically() throws {
        let config = try GatewayConfiguration(baseURL: #require(URL(string: "http://127.0.0.1:18791")), token: "")
        func measuredHeight(replyTo: ComposerReplyDraft?) -> CGFloat {
            let view = AssistantComposer(
                configuration: config,
                rootChat: true,
                draft: .constant(""),
                attachments: .constant([]),
                references: .constant([]),
                replyTo: .constant(replyTo),
                showingPhotoPicker: .constant(false),
                showingFilePicker: .constant(false),
                showingCameraPicker: .constant(false),
                voiceMode: .constant(false),
                showingReferencePicker: .constant(false),
                referenceKind: .constant(.note),
                isActionPanelExpanded: .constant(false),
                attachmentError: .constant(nil),
                onSwitchAgent: nil,
                onInputFocusChanged: { _ in },
                onSend: {},
                onStop: {},
                onVoiceStart: {},
                onVoiceAttachment: { _ in },
                isComposerFocused: FocusState<Bool>().projectedValue
            )
            let host = UIHostingController(rootView: view)
            return host.sizeThatFits(in: CGSize(width: 393, height: 500)).height
        }

        let baseHeight = measuredHeight(replyTo: nil)
        let replyHeight = measuredHeight(replyTo: ComposerReplyDraft(
            messageId: "m-1", role: "assistant", authorName: "Ada",
            preview: "你是想问 xopc 能不能免费用，还是想给某件事找个免费方案？", mediaSummary: nil
        ))
        let delta = replyHeight - baseHeight
        #expect(delta > 36 && delta < 76)
    }

    @Test func noteRichCanvasStartsNearTopWithoutExcessGap() throws {
        let config = try GatewayConfiguration(baseURL: #require(URL(string: "http://127.0.0.1:18791")), token: "")
        let view = NavigationStack {
            NoteDetailView(
                configuration: config,
                noteID: nil,
                onOpenConversation: { _, _, _ in },
                startsEditing: true
            )
        }
        let host = UIHostingController(rootView: view)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))

        func findFirstTextInput(in root: UIView) -> UIView? {
            if root is UITextView || root is UITextField {
                return root
            }
            for subview in root.subviews {
                if let match = findFirstTextInput(in: subview) {
                    return match
                }
            }
            return nil
        }

        let input = findFirstTextInput(in: host.view)
        #expect(input != nil)
        if let input {
            let minY = input.convert(input.bounds, to: window).minY
            #expect(minY < 160, "Title input should sit cleanly near the top below the nav bar, got minY=\(minY)")
        }
        window.isHidden = true
    }

    @MainActor
    @Test func verticalRevealLayoutUnfoldsInPlaceFromTopWithoutSlidingAboveTrigger() {
        let rows = [
            LiveStepRow(id: "ms:1", kind: "milestone", title: "梳理移动端动画方案", target: nil, count: 1, meta: nil, status: "done"),
            LiveStepRow(id: "t1", kind: "tool", title: "检索代码库实现", target: "AssistantActivityView.swift", count: 2, meta: "0.4s", status: "running")
        ]

        func measureHeight(progress: CGFloat) -> CGFloat {
            let view = MobileVerticalRevealLayout(progress: progress) {
                LiveExecutionDetailDrawer(rows: rows)
                    .padding(.top, 4)
            }
            .clipped()
            .frame(width: 340, alignment: .topLeading)
            let host = UIHostingController(rootView: view)
            return host.sizeThatFits(in: CGSize(width: 340, height: CGFloat.greatestFiniteMagnitude)).height
        }

        let collapsed = measureHeight(progress: 0)
        let halfway = measureHeight(progress: 0.5)
        let expanded = measureHeight(progress: 1)

        #expect(collapsed == 0)
        #expect(expanded > 40)
        #expect(abs(halfway - expanded * 0.5) < 1.0)
    }

    @MainActor
    @Test func composerShellLayoutPreservesGeometryAcrossCollapsedAndExpandedStates() {
        func measure(expanded: Bool) -> CGSize {
            let shell = ChatComposerShell(
                expanded: expanded,
                leading: { Color.clear.frame(width: 44, height: 44) },
                input: { Text("Ask Ada").frame(maxWidth: .infinity, minHeight: 40, alignment: .leading) },
                trailing: { Color.clear.frame(width: 44, height: 44) }
            )
            .frame(width: 350)
            let host = UIHostingController(rootView: shell)
            return host.sizeThatFits(in: CGSize(width: 350, height: CGFloat.greatestFiniteMagnitude))
        }

        let collapsed = measure(expanded: false)
        let expanded = measure(expanded: true)

        #expect(collapsed.height >= MobileDockLayout.controlHeight)
        #expect(collapsed.height < 64)
        #expect(expanded.height > collapsed.height + 32)
        #expect(expanded.height < 120)
    }
}

private extension AssistantTests {
    static let incomingData = Data(#"""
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

    static let bulkReadData = Data(#"""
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

    static let singleReadData = Data(#"""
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
}
